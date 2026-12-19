// Centro avvisi (#101, #102, solo owner): campanella nella barra in alto con i non letti, voce "Avvisi" in Gestione e pagina #/avvisi con filtri a chip
// (gravità, letti/non letti), dettaglio con la soluzione e il comando copiabile, "Segna come letto" e "Segna tutti come letti".
// Convenzioni: prefisso av_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità (docs/accessibilita.md): la gravità è sempre scritta a parole, i filtri sono pulsanti con aria-pressed, i nuovi avvisi si annunciano
// (i critici sulla regione #allarme), il fuoco non si perde quando una riga sparisce.
export const AVVISI = String.raw`
// ---------------------------------------------------------------- Avvisi
var AV_GRAVITA=[['critico','Critico','rosso'],['errore','Errore','ambra'],['normale','Normale','']];
var AV_PAG=30;
var av_st={gravita:'',stato:'tutti',righe:[],totale:0,seq:0,aperto:null,idMax:0};
function av_nome_gravita(g){var x=AV_GRAVITA.filter(function(a){return a[0]===g;})[0];return x?x[1]:g;}
function av_tono(g){var x=AV_GRAVITA.filter(function(a){return a[0]===g;})[0];return x?x[2]:'';}
/** Testo accessibile della campanella: sempre il numero, mai solo il colore. */
function av_etichetta(c){
  if(!c||!c.non_letti)return 'Avvisi: nessun avviso non letto';
  return 'Avvisi: '+c.non_letti+(c.non_letti===1?' non letto':' non letti')+(c.critici?', di cui '+c.critici+(c.critici===1?' critico':' critici'):'');
}
/** La campanella in alto: si crea una volta sola (disegnaBarra), poi la aggiorna av_campanella_aggiorna. */
function av_campanella(){
  if(!puo('avvisi'))return null;
  return E('button',{type:'button',class:'btn ghost ic av-camp',id:'av-camp','aria-label':av_etichetta(S.avvisi),title:'Avvisi',on:{click:function(){vai('avvisi?stato=non_letti');}}},[I('campana'),E('span',{class:'bd',id:'av-camp-n','aria-hidden':'true',hidden:true})]);
}
function av_campanella_aggiorna(){
  var b=$('#av-camp');if(!b)return;
  var c=S.avvisi||{non_letti:0,critici:0},n=$('#av-camp-n');
  b.setAttribute('aria-label',av_etichetta(c));
  b.setAttribute('title',av_etichetta(c));
  b.className='btn ghost ic av-camp'+(c.critici?' crit':'');
  if(n){n.textContent=c.non_letti>99?'99+':String(c.non_letti);n.hidden=!c.non_letti;}
}
/** Conteggio dei non letti: alimenta campanella e badge della voce di menu. Annuncia i nuovi (i critici come allarme); la prima lettura non annuncia nulla. */
function av_conteggio(opz){
  if(!puo('avvisi'))return Promise.resolve();
  return api('/avvisi/conteggio',null,opz).then(function(c){
    var prima=S.avvisi;
    S.avvisi={non_letti:c.non_letti||0,critici:c.critici||0};
    S.badge.avvisi=S.avvisi.non_letti;
    av_campanella_aggiorna();
    if(prima){
      if(S.avvisi.critici>prima.critici)annuncia('Nuovo avviso critico. Avvisi non letti: '+S.avvisi.non_letti,true);
      else if(S.avvisi.non_letti>prima.non_letti)annuncia('Nuovi avvisi: '+(S.avvisi.non_letti-prima.non_letti)+'. Non letti: '+S.avvisi.non_letti,false);
    }
  }).catch(function(e){if(e&&e.status===401&&S.oggiVivo)segnaScaduta(e);});
}
// tornando sulla scheda si rilegge subito il conteggio (oltre al giro di un minuto di aggiornaBadge)
document.addEventListener('visibilitychange',function(){if(!document.hidden&&S.me&&puo('avvisi')&&!(S.oggiVivo&&sessioneScaduta()))aggiornaBadge();});

function av_copia(testo){
  var ok=function(){avviso('Comando copiato');},ko=function(){avviso('Non riesco a copiare: selezionalo e copialo a mano',true);};
  try{navigator.clipboard.writeText(testo).then(ok,ko);}catch(e){ko();}
}
function av_param(){return {gravita:av_st.gravita,stato:av_st.stato==='tutti'?'':av_st.stato};}
function av_errore(el,e,riprova){
  el.textContent='';
  if(e&&e.status===503){el.appendChild(vuoto('Avvisi non ancora disponibili',e.message,'campana'));return;}
  el.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare gli avvisi. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
/** Dettaglio di un avviso: testo, soluzione (dove, passi, comando copiabile). */
function av_dettaglio(v){
  var c=[E('p',{text:v.testo})];
  if(v.ripetizioni>1)c.push(E('p',{class:'mut',text:'Si è ripetuto '+v.ripetizioni+' volte (ultima: '+data(v.ultimo_il)+').'}));
  if(v.soluzione){
    c.push(E('p',null,E('b',{text:'Come risolvere (dove: '+v.soluzione.dove+')'})));
    c.push(E('ol',null,v.soluzione.passi.map(function(p){return E('li',{text:p});})));
    if(v.soluzione.comando){
      c.push(E('p',null,E('b',{text:'Comando da copiare e incollare nel terminale del '+(v.soluzione.dove==='VPS'?'VPS':'Mac')})));
      c.push(E('code',{class:'av-cmd',text:v.soluzione.comando}));
      c.push(E('div',{class:'row w'},btn('Copia il comando',function(){av_copia(v.soluzione.comando);},'sm','copia')));
    }
  }else c.push(E('p',{class:'mut',text:'Nessuna azione prevista: è solo un’informazione per te.'}));
  return c;
}
function av_riga(c,v){
  var idc='av-d'+v.id,corpo=E('div',{class:'av-corpo',id:idc,hidden:true},av_dettaglio(v));
  var det=E('button',{type:'button',class:'btn sm','aria-expanded':'false','aria-controls':idc,'aria-label':'Dettagli: '+v.titolo},'Dettagli');
  det.addEventListener('click',function(){
    var apri=corpo.hidden;corpo.hidden=!apri;
    det.setAttribute('aria-expanded',apri?'true':'false');det.setAttribute('aria-label',(apri?'Nascondi i dettagli: ':'Dettagli: ')+v.titolo);det.textContent=apri?'Nascondi':'Dettagli';
  });
  var az=E('div',{class:'av-az'},det);
  var li=E('li',{class:'av-voce'+(v.letto?'':' nl')+(v.gravita==='critico'?' critico':''),'data-id':String(v.id)});
  if(!v.letto){
    az.appendChild(E('button',{type:'button',class:'btn sm','aria-label':'Segna come letto: '+v.titolo,text:'Segna come letto',on:{click:function(){av_segna(c,v,li,det);}}}));
  }
  li.appendChild(E('div',{class:'av-top'},[
    E('div',{class:'av-c'},[
      E('div',{class:'av-t'},[tag(av_nome_gravita(v.gravita),av_tono(v.gravita)),v.letto?null:tag('Non letto','blu'),v.titolo]),
      E('div',{class:'av-meta'},[E('time',{datetime:v.ultimo_il,text:data(v.ultimo_il)}),v.ripetizioni>1?' · ripetuto '+v.ripetizioni+' volte':'',v.business?' · attività '+nomeBiz(v.business):''])
    ]),
    az
  ]));
  li.appendChild(corpo);
  c.ul.appendChild(li);
  return li;
}
function av_aggiorna_testata(c){
  var n=av_st.righe.length;
  c.n.textContent=n?'Mostrati '+num(n)+' di '+num(av_st.totale):'Nessun avviso';
  var resta=av_st.totale-n;
  c.piu.hidden=resta<=0;
  if(resta>0)c.piuBt.textContent='Carica altri ('+num(resta)+')';
  var nl=S.avvisi?S.avvisi.non_letti:0;
  c.tutti.disabled=!nl;
  c.tutti.textContent=nl?'Segna tutti come letti ('+nl+')':'Segna tutti come letti';
}
function av_vuoto(){
  var filtrato=av_st.gravita||av_st.stato!=='tutti';
  return vuoto(filtrato?'Nessun avviso con questi filtri':'Nessun avviso','Compaiono qui le segnalazioni del servizio (anomalie, pagamenti da guardare, accessi anomali). Si conservano 90 giorni.','campana');
}
/** Segna letto un avviso: la riga si aggiorna sul posto; con il filtro "non letti" sparisce e il fuoco passa alla riga dopo (o alla pagina). */
function av_segna(c,v,li,det){
  chiama('POST','/avvisi/'+v.id+'/letto',{}).then(function(){
    av_st.righe=av_st.righe.map(function(x){return x.id===v.id?Object.assign({},x,{letto:true}):x;});
    if(av_st.stato==='non_letti'){
      var prossima=li.nextSibling,aveva=li.contains(document.activeElement);
      li.parentNode.removeChild(li);
      av_st.righe=av_st.righe.filter(function(x){return x.id!==v.id;});av_st.totale=Math.max(0,av_st.totale-1);
      if(aveva){var f=prossima&&prossima.querySelector('button');if(f)f.focus();else{var h=$('#vista h1');if(h){h.setAttribute('tabindex','-1');h.focus();}}}
      if(!av_st.righe.length&&!c.ul.firstChild){c.lista.textContent='';c.lista.appendChild(av_vuoto());}
    }else{
      var rr=av_riga_in_posto(c,Object.assign({},v,{letto:true}),li);
      var b=rr&&rr.querySelector('button');if(b)b.focus();
    }
    return av_conteggio().then(function(){av_aggiorna_testata(c);menu();annuncia('Avviso segnato come letto',false);});
  }).catch(fallita);
}
/** Ridisegna una riga al suo posto (dopo "segna letto" con filtro non attivo): stessa posizione, stato aperto/chiuso conservato. */
function av_riga_in_posto(c,v,vecchia){
  var tmp=document.createElement('ul'),salva=c.ul;
  c.ul=tmp;var nuova=av_riga(c,v);c.ul=salva;
  var aperta=!vecchia.querySelector('.av-corpo').hidden;
  if(aperta){var bt=nuova.querySelector('button[aria-expanded]');if(bt)bt.click();}
  salva.replaceChild(nuova,vecchia);
  return nuova;
}
function av_pagina(c){
  var n=av_st.seq;
  return api('/avvisi',Object.assign(av_param(),{limite:AV_PAG,offset:av_st.righe.length})).then(function(d){
    if(n!==av_st.seq)return null;
    av_st.totale=d.totale;av_st.righe=av_st.righe.concat(d.voci);
    if(d.id_massimo>av_st.idMax)av_st.idMax=d.id_massimo; // l'id piu' alto che la pagina conosce: "segna tutti" non tocca gli avvisi arrivati dopo
    return d;
  });
}
function av_cerca(c){
  var n=++av_st.seq;
  av_st.righe=[];av_st.totale=0;c.occupato=false;av_st.idMax=0;
  c.lista.textContent='';c.lista.appendChild(E('div',{class:'vuoto',role:'status',text:'Caricamento degli avvisi in corso…'}));
  c.piu.hidden=true;c.n.textContent='';
  av_filtri(c);
  return av_pagina(c).then(function(d){
    if(!d)return;
    c.lista.textContent='';
    if(!d.voci.length){c.lista.appendChild(av_vuoto());av_aggiorna_testata(c);return;}
    c.ul=E('ul',{class:'av-lista','aria-label':'Elenco degli avvisi'});
    d.voci.forEach(function(v){av_riga(c,v);});
    c.lista.appendChild(c.ul);
    av_aggiorna_testata(c);
  }).catch(function(e){if(n!==av_st.seq)return;av_errore(c.lista,e,function(){av_cerca(c);});});
}
function av_altri(c){
  if(c.occupato)return;
  c.occupato=true;c.piuBt.setAttribute('aria-disabled','true');
  av_pagina(c).then(function(d){
    c.occupato=false;c.piuBt.removeAttribute('aria-disabled');
    if(!d)return;
    var primo=null,aveva=document.activeElement===c.piuBt;
    d.voci.forEach(function(v){var r=av_riga(c,v);if(!primo)primo=r;});
    av_aggiorna_testata(c);
    if(aveva&&c.piu.hidden&&primo){var b=primo.querySelector('button');if(b)b.focus();}
  }).catch(function(e){c.occupato=false;c.piuBt.removeAttribute('aria-disabled');fallita(e);});
}
/** Chip di filtro: pulsanti con aria-pressed (uno attivo per gruppo), non un menu: si vedono tutte le scelte. */
function av_chip(gruppo,voci,chiave,c){
  var fs=E('fieldset',{class:'av-gruppo'},E('legend',{text:gruppo}));
  voci.forEach(function(x){
    var on=av_st[chiave]===x[0];
    fs.appendChild(E('button',{type:'button',class:'fchip'+(on?' on':''),'aria-pressed':on?'true':'false',text:x[1],on:{click:function(){
      if(av_st[chiave]===x[0])return;
      av_st[chiave]=x[0];av_cerca(c).then(function(){annuncia(c.n.textContent||'Nessun avviso',false);});
    }}}));
  });
  return fs;
}
function av_filtri(c){
  var fuoco=document.activeElement&&c.barra.contains(document.activeElement)?document.activeElement.textContent:null;
  c.barra.textContent='';
  c.barra.appendChild(av_chip('Gravità',[['','Tutte'],['critico','Critici'],['errore','Errori'],['normale','Normali']],'gravita',c));
  c.barra.appendChild(av_chip('Stato',[['tutti','Tutti'],['non_letti','Non letti'],['letti','Letti']],'stato',c));
  if(av_st.gravita||av_st.stato!=='tutti')c.barra.appendChild(btn('Azzera filtri',function(){av_st.gravita='';av_st.stato='tutti';av_cerca(c);},'sm'));
  if(fuoco){var b=$$('button',c.barra).filter(function(x){return x.textContent===fuoco;})[0];if(b)b.focus();}
}
function avvisiPagina(){
  if(!puo('avvisi')){var pg0=pagina('Avvisi');pg0.appendChild(vuoto('Non disponibile per il tuo ruolo','','lucchetto'));return Promise.resolve();}
  var R=rotta();
  av_st.stato=R.qs.stato==='non_letti'||R.qs.stato==='letti'?R.qs.stato:'tutti';
  av_st.gravita=['critico','errore','normale'].indexOf(R.qs.gravita)>=0?R.qs.gravita:'';
  var c={ul:null,occupato:false,lista:E('div'),barra:E('div',{class:'av-filtri',role:'group','aria-label':'Filtri degli avvisi'}),n:E('span',{class:'mut',role:'status','aria-live':'polite'}),piuBt:null,piu:null,tutti:null};
  c.tutti=btn('Segna tutti come letti',function(){
    chiama('POST','/avvisi/letti',av_st.idMax>0?{fino_a_id:av_st.idMax}:{}).then(function(r){
      return av_conteggio().then(function(){menu();annuncia(r.aggiornati+(r.aggiornati===1?' avviso segnato come letto':' avvisi segnati come letti'),false);return av_cerca(c);});
    }).catch(fallita);
  },'sm','fatto');
  c.piuBt=E('button',{type:'button',class:'btn sm',text:'Carica altri'});
  c.piuBt.addEventListener('click',function(){av_altri(c);});
  c.piu=E('div',{hidden:true},E('div',{class:'more'},c.piuBt));
  var pg=pagina('Avvisi',null,'tutto ciò che il servizio ha segnalato, conservato 90 giorni');
  pg.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},['Elenco',E('span',{class:'sp'}),c.n,c.tutti]),
    c.barra,
    c.lista,
    c.piu
  ]));
  return av_cerca(c);
}
`;

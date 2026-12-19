// Sezione Ticket: viste con i numeri | elenco | area di lavoro (conversazione, risposta/nota, proprietà). Modello: gli help desk professionali.
export const TICKET = String.raw`
/** Come BULK_MAX del servizio: tanti ticket per volta nella modifica in blocco (uno alla volta su ClickUp). */
var BULK_MAX=20;
var VISTE=[
  ['da_prendere','Da prendere','da_prendere','blu','inbox'],
  ['miei','Assegnati a me','miei','','utente'],
  ['non_assegnati','Non assegnati','non_assegnati','','livelli'],
  ['in_attesa','In attesa del cliente','in_attesa','','clessidra'],
  ['sla_scaduti','SLA scaduti','sla_scaduti','rosso','allarme'],
  ['sla_rischio','SLA a rischio (4 h)','sla_a_rischio','ambra','orologio'],
  ['aperti','Tutti gli aperti','aperti','','ticket'],
  ['bozze','Bozze (SLA non avviato)',null,'','nota'],
  ['risolti','Risolti di recente','risolti_7g','','ok'],
  ['tutti','Tutti i ticket',null,'','livelli']
];
/** Filtro per stato dall'hash (#/ticket?stato=aperto o più stati separati da virgola): solo gli stati noti, senza doppioni. */
function statiDaQuery(v){
  var l=[];String(v||'').split(',').forEach(function(x){if(Object.prototype.hasOwnProperty.call(ST,x)&&l.indexOf(x)<0)l.push(x);});
  return l.join(',');
}
function etichettaStati(v){return v===APERTI?'Aperti':String(v).split(',').map(function(x){return ST[x]||x;}).join(', ');}
/** Hash della pagina Ticket (con il ticket aperto, se c'è) che conserva il filtro per stato: ricaricando la pagina il filtro resta. */
function hashTicket(ref){return '#/'+conQuery('ticket'+(ref?'/'+enc(ref):''),{stato:S.t.stato});}
function parametriTicket(){
  var t=S.t,p={business:bz(),q:t.q,priorita:t.prio,fonte:t.fonte,piano:t.piano,ordine:t.ordine};
  switch(t.vista){
    case 'da_prendere':p.stato='aperto';p.non_assegnati='true';p.ordine=p.ordine||'scadenza';break;
    case 'miei':p.stato=APERTI;p.assegnato=io();p.ordine=p.ordine||'scadenza';break;
    case 'non_assegnati':p.stato=APERTI;p.non_assegnati='true';p.ordine=p.ordine||'scadenza';break;
    case 'in_attesa':p.stato='in_attesa_cliente';break;
    case 'sla_scaduti':p.scaduti='true';p.ordine=p.ordine||'scadenza';break;
    case 'sla_rischio':p.a_rischio='true';p.ordine=p.ordine||'scadenza';break;
    case 'aperti':p.stato=APERTI;p.ordine=p.ordine||'scadenza';break;
    case 'bozze':p.stato='bozza';p.ordine=p.ordine||'recenti';break;
    case 'risolti':p.stato='risolto,chiuso';p.ordine=p.ordine||'recenti';break;
    default:break;
  }
  if(t.stato)p.stato=t.stato;
  return p;
}
function sostituisciSegnaposto(testo,t){
  return String(testo).split('{{cliente}}').join(t.cliente_nome||'cliente').split('{{agente}}').join(S.me.nome).split('{{rif}}').join(t.ref);
}

function ticketPagina(){
  var R=rotta(),t=S.t;
  // l'hash decide il filtro per stato: un filtro nuovo parte dalla vista "Tutti i ticket", senza filtro l'elenco torna normale
  var st=statiDaQuery(R.qs.stato);
  if(st!==(t.stato||'')){t.stato=st;t.offset=0;t.sel={};t.aperto=null;if(st)t.vista='tutti';}
  if(!t.righe)t.righe=[];
  t.sel=t.sel||{};
  return Promise.all([api('/ticket-viste',{business:bz()}),api('/viste',{sezione:'ticket'}).catch(function(){return {viste:[]};}),S.risposte?Promise.resolve(null):api('/risposte-rapide').then(function(r){S.risposte=r.risposte;}).catch(function(){S.risposte=[];}),S.ticketOpz?Promise.resolve(null):api('/ticket-opzioni').then(function(r){S.ticketOpz=r;}).catch(function(){S.ticketOpz={assegnatari:[],business:[]};})]).then(function(r){
    t.conti=r[0];S.viste=r[1].viste;
    var v=$('#vista');v.textContent='';
    var elc=E('div',{class:'elc'});
    var ws=E('div',{class:'ws vuota',id:'ws'},vuoto('Nessun ticket selezionato','Scegli un ticket dall’elenco, oppure usa j e k per scorrere.','ticket'));
    v.appendChild(E('div',{class:'tk'},[elc,ws]));
    disegnaElencoTicket(elc);
    S.tasti=tastiTicket;
    return caricaRighe(true).then(function(){
      if(R.sub)apriTicket(R.sub);
      else if(t.aperto&&t.righe.some(function(x){return x.ref===t.aperto;}))apriTicket(t.aperto);
    });
  });
}
function nomeVista(){
  var t=S.t,c=t.conti||{};
  var salvata=String(t.vista).indexOf('v:')===0?S.viste.filter(function(x){return 'v:'+x.id===t.vista;})[0]:null;
  if(salvata)return {nome:salvata.nome,icona:'filtro',n:null};
  var x=VISTE.filter(function(v){return v[0]===t.vista;})[0]||VISTE[VISTE.length-1];
  return {nome:x[1],icona:x[4]||'ticket',n:x[2]?c[x[2]]:null};
}
function menuViste(ancora){
  var t=S.t,c=t.conti||{};
  var scegli=function(f){return function(){f();S.t.stato='';t.offset=0;t.sel={};t.aperto=null;history.replaceState(null,'','#/ticket');ticketPagina();};};
  var voci=[{titolo:'Viste'}].concat(VISTE.map(function(x){var n=x[2]?c[x[2]]:null;return {testo:x[1],icona:x[4]||'ticket',on:t.vista===x[0],hint:n!=null?String(n):'',fn:scegli(function(){t.vista=x[0];})};}));
  voci.push({sep:1});voci.push({titolo:'Le mie viste'});
  if(!S.viste.length)voci.push({testo:'Nessuna vista salvata',icona:'filtro',fn:function(){}});
  S.viste.forEach(function(x){voci.push({testo:x.nome+(x.condivisa?' · condivisa':''),icona:'filtro',on:t.vista==='v:'+x.id,fn:scegli(function(){var f=x.filtro||{};S.t={vista:'v:'+x.id,q:f.q,prio:f.prio,fonte:f.fonte,piano:f.piano,ordine:f.ordine,filtroVista:f};t=S.t;})});});
  voci.push({sep:1});
  voci.push({testo:'Salva i filtri attuali…',icona:'piu',fn:salvaVistaTicket});
  S.viste.filter(function(x){return x.mia;}).forEach(function(x){voci.push({testo:'Elimina la vista "'+x.nome+'"',icona:'elimina',fn:function(){chiama('DELETE','/viste/'+x.id).then(function(){avviso('Vista eliminata');if(S.t.vista==='v:'+x.id)S.t.vista='tutti';ticketPagina();}).catch(fallita);}});});
  popover(ancora,vociMenu(voci));
}
function salvaVistaTicket(){
  var t=S.t;
  var nome=inp('vs-nome','','text',{maxlength:'60',placeholder:'Es. Urgenti da richiamare'}),cond=E('input',{type:'checkbox',id:'vs-cond'});
  modale('Salva vista',E('div',{class:'col'},[campo('Nome',nome),E('label',{class:'ck'},[cond,'Condividi con gli altri utenti'])]),[{testo:'Annulla'},{testo:'Salva',pri:true,fn:function(){
    var n=val('vs-nome');if(!n){avviso('Scrivi un nome',true);return;}
    var filtro={q:t.q,prio:t.prio,fonte:t.fonte,piano:t.piano,ordine:t.ordine,vista:t.vista.indexOf('v:')===0?'tutti':t.vista};
    chiama('POST','/viste',{sezione:'ticket',nome:n,filtro:filtro,condivisa:spunta('vs-cond')}).then(function(){chiudiModale();avviso('Vista salvata');ticketPagina();}).catch(fallita);
  }}]);
}
function disegnaElencoTicket(elc){
  var t=S.t;elc.textContent='';
  var q=E('input',{type:'search',id:'t-q',placeholder:'Cerca nei ticket',value:t.q||'','aria-label':'Cerca nei ticket'});
  var rifai=function(){t.offset=0;disegnaElencoTicket(elc);caricaRighe(true);};
  q.addEventListener('keydown',function(e){if(e.key==='Enter'){t.q=q.value.trim();rifai();}});
  var pianiTutti=[];Object.keys(S.piani.per_business||{}).forEach(function(b){S.piani.per_business[b].forEach(function(x){if(x!=='nessuno'&&pianiTutti.indexOf(x)<0)pianiTutti.push(x);});});
  var filtri=E('div',{class:'row w'},[
    t.stato?chipRimovibile('Stato',etichettaStati(t.stato),function(){t.stato='';history.replaceState(null,'',hashTicket(t.aperto));rifai();}):null,
    fchip('Priorità',['urgente','alta','normale','bassa'].map(function(x){return [x,PR[x]];}),t.prio,function(v){t.prio=v;rifai();}),
    fchip('Piano SLA',[['standard','Standard'],['nessuno','Senza scadenze']].concat(pianiTutti.map(function(x){return [x,'Piano '+x];})),t.piano,function(v){t.piano=v;rifai();}),
    fchip('Ordine',[['scadenza','Per scadenza SLA'],['recenti','Più recenti'],['vecchi','Più vecchi'],['priorita','Per priorità']],t.ordine,function(v){t.ordine=v;rifai();})
  ]);
  var nv=nomeVista();
  var selVista=E('button',{type:'button','data-pop':'1',class:'btn vsel',on:{click:function(e){menuViste(e.currentTarget);}}},[I(nv.icona,'s'),E('b',{text:nv.nome}),nv.n!=null?E('span',{class:'nn',text:nv.n}):null,I('giu','s')]);
  elc.appendChild(E('div',{class:'top'},[
    E('h1',{class:'sr',text:'Ticket'}),
    E('div',{class:'row'},[selVista,E('span',{class:'sp'}),puo('ticketScrive')?btn('Nuovo',nuovoTicket,'pri','piu'):null,btn('',function(){var p=parametriTicket();delete p.ordine;scarica('/export/ticket',p);},'ic','scarica','Esporta i ticket in CSV')]),
    E('div',{class:'row'},E('div',{class:'sp'},q)),
    filtri,
    E('div',{class:'mut',id:'t-conta'})
  ]));
  elc.appendChild(E('div',{id:'t-bulk'}));
  elc.appendChild(E('div',{id:'t-righe'}));
  elc.appendChild(E('div',{class:'more',id:'t-altri'}));
}
function caricaRighe(reset){
  var t=S.t,p=parametriTicket();
  if(reset){t.righe=[];t.offset=0;}
  p.limite=PAG;p.offset=t.offset||0;
  return api('/ticket',p).then(function(d){
    t.righe=t.righe.concat(d.ticket);t.totale=d.totale;disegnaRighe();
  }).catch(fallita);
}
function evidenzia(){$$('.tr').forEach(function(r){var su=r.getAttribute('data-ref')===S.t.aperto,b=$('.rl',r);r.classList.toggle('sel',su);if(b){if(su)b.setAttribute('aria-current','true');else b.removeAttribute('aria-current');}});}
function rigaTicketLista(x){
  var t=S.t,s=statoSla(x);
  var cb=E('input',{type:'checkbox','aria-label':'Seleziona il ticket: '+x.oggetto,on:{click:function(e){e.stopPropagation();},change:function(e){
    if(e.target.checked){
      if(Object.keys(t.sel).length>=BULK_MAX){e.target.checked=false;avviso('Puoi selezionare al massimo '+BULK_MAX+' ticket per volta',true);return;}
      t.sel[x.ref]=true;
    }else delete t.sel[x.ref];
    disegnaBulk();
  }}});
  if(t.sel[x.ref])cb.setAttribute('checked','');
  return E('div',{class:'tr '+x.priorita+(t.aperto===x.ref?' sel':''),'data-ref':x.ref,on:{click:function(){selezionaTicket(x.ref);}}},[
    puo('ticketScrive')?cb:null,
    av(x.cliente_nome||x.cliente_email||nomeBiz(x.business)),
    E('div',{class:'cn'},[
      // il titolo e' un pulsante: l'intera riga si clicca con il mouse, da tastiera si arriva qui con Tab (oltre a j e k)
      E('div',{class:'og'},E('button',{type:'button',class:'rl','aria-current':t.aperto===x.ref?'true':null,on:{click:function(ev){ev.stopPropagation();selezionaTicket(x.ref);}},text:x.oggetto})),
      E('div',{class:'sb'},[prio(x.priorita),stDot(x.stato),E('span',{text:[x.cliente_nome||x.cliente_email||'Cliente sconosciuto',fa(x.aperto_il)].join(' · ')})])
    ]),
    E('div',{class:'dx'},[s?tag(s.corto,s.tono):null,av(x.assegnato_a,null,true)])
  ]);
}
function disegnaRighe(){
  var t=S.t,box=$('#t-righe');if(!box)return;
  box.textContent='';
  if(!t.righe.length)box.appendChild(vuoto('Nessun ticket in questa vista',puo('ticketScrive')?'Prova un’altra vista o altri filtri. Per aprire un ticket usa il pulsante Nuovo in alto, oppure crealo direttamente in ClickUp, nella lista Ticket.':'Prova un’altra vista o altri filtri. I ticket si aprono dal portale da chi può farlo o direttamente in ClickUp, nella lista Ticket.','ticket'));
  t.righe.forEach(function(x){box.appendChild(rigaTicketLista(x));});
  $('#t-conta').textContent=num(t.totale||0)+' ticket';
  var altri=$('#t-altri');altri.textContent='';
  if(t.righe.length<(t.totale||0))altri.appendChild(btn('Carica altri ('+num(t.totale-t.righe.length)+')',function(){t.offset=t.righe.length;caricaRighe(false);},'sm'));
  disegnaBulk();
}
function disegnaBulk(){
  var t=S.t,box=$('#t-bulk');if(!box)return;box.textContent='';
  var refs=Object.keys(t.sel||{});
  if(!refs.length||!puo('ticketScrive'))return;
  function su(mod,msg){
    // una sola richiesta: il servizio li aggiorna uno alla volta, entro il limite di richieste di ClickUp
    chiama('POST','/ticket/bulk',Object.assign({refs:refs},mod)).then(function(r){
      var ko=r.risultati.filter(function(x){return !x.ok;});
      t.sel={};
      if(ko.length)avviso((r.risultati.length-ko.length)+' ticket aggiornati, '+ko.length+' no: '+ko[0].errore,true);
      else avviso(refs.length+' ticket aggiornati'+(msg?': '+msg:''));
      aggiornaTutto();
    }).catch(function(e){fallita(e);aggiornaTutto();});
  }
  box.appendChild(E('div',{class:'bulk'},[
    E('b',{text:refs.length+' selezionati (massimo '+BULK_MAX+' per volta)'}),
    btn('Assegna a me',function(){su({assegnato_a:io()});},'sm'),
    (function(){var s=sel('b-ass',assegnatariOpz(),'','Assegna a…');s.addEventListener('change',function(){if(s.value)su({assegnato_a:s.value});});return s;})(),
    (function(){var s=sel('b-st',Object.keys(ST).map(function(k){return [k,ST[k]];}),'','Stato…');s.addEventListener('change',function(){if(s.value)su({stato:s.value});});return s;})(),
    btn('Annulla',function(){t.sel={};disegnaRighe();},'ghost sm')
  ]));
}
function aggiornaTutto(){
  var t=S.t;
  return Promise.all([api('/ticket-viste',{business:bz()}).then(function(c){t.conti=c;S.badge.ticket=c.da_prendere;}),caricaRighe(true)]).then(function(){var e=$('.elc');if(e)disegnaElencoTicket(e),disegnaRighe();menu();});
}
function selezionaTicket(ref){
  S.t.aperto=ref;history.replaceState(null,'',hashTicket(ref));evidenzia();apriTicket(ref);
}
function tastiTicket(ev){
  var t=S.t,i=t.righe.findIndex(function(x){return x.ref===t.aperto;});
  if(ev.key==='j'||ev.key==='k'){
    var n=ev.key==='j'?Math.min(i+1,t.righe.length-1):Math.max(i<0?0:i-1,0);
    if(t.righe[n]){selezionaTicket(t.righe[n].ref);var el=$('.tr[data-ref="'+(window.CSS&&CSS.escape?CSS.escape(t.righe[n].ref):t.righe[n].ref)+'"]');if(el&&el.scrollIntoView)el.scrollIntoView({block:'nearest'});}
    return;
  }
  if(ev.key==='Escape'&&t.aperto){t.aperto=null;history.replaceState(null,'',hashTicket());evidenzia();var ws=$('#ws');ws.className='ws vuota';ws.textContent='';ws.appendChild(vuoto('Nessun ticket selezionato','','ticket'));return;}
  if(!t.aperto||!puo('ticketScrive'))return;
  if(ev.key==='a'){ev.preventDefault();modificaTicket(t.aperto,{assegnato_a:io()},'Assegnato a te');}
  else if(ev.key==='e'){ev.preventDefault();modificaTicket(t.aperto,{stato:'risolto'},'Ticket risolto');}
  else if(ev.key==='r'){ev.preventDefault();var ta=$('#r-testo');if(ta)ta.focus();}
}
function modificaTicket(ref,mod,msg){
  return chiama('PATCH','/ticket/'+enc(ref),mod).then(function(){avviso(msg||'Salvato');return aggiornaTutto();}).then(function(){if(S.t.aperto===ref)apriTicket(ref);}).catch(function(e){fallita(e);if(S.t.aperto===ref)apriTicket(ref);});
}
function assegnatariOpz(){return ((S.ticketOpz&&S.ticketOpz.assegnatari)||[]).map(function(u){return [u.valore,u.nome];});}
/** Piani scegliibili sul singolo ticket: standard (vuoto) e i piani dell'attività; "nessun SLA" si imposta solo come piano predefinito dell'attività. */
function pianiTicket(bs){
  var o=[['','Standard dell’attività']];
  pianiDi(bs).forEach(function(x){if(x!=='nessuno')o.push([x,'Piano '+x]);});
  return o;
}
function nuovoTicket(){
  var bus=(S.me.business||S.opz.business||[]);
  var bsel=sel('nt-bus',bus.map(function(x){return [x,nomeBiz(x)];}),S.business||bus[0]||'');
  var psel=sel('nt-piano',pianiTicket([bsel.value]),'');
  bsel.addEventListener('change',function(){psel.textContent='';pianiTicket([bsel.value]).forEach(function(o){psel.appendChild(E('option',{value:o[0],text:o[1]}));});scegliCliente(null);});
  var clienteId=null,clienteNome=E('div',{class:'mut',id:'nt-cl-nome',role:'status','aria-live':'polite',text:'Nessun cliente collegato'}),esiti=E('div',{class:'col',id:'nt-cl-esiti',role:'group','aria-label':'Risultati della ricerca del cliente'});
  function scegliCliente(c){
    clienteId=c?c.clickup_task_id:null;clienteNome.textContent=c?'Cliente: '+c.nome:'Nessun cliente collegato';esiti.textContent='';
  }
  var cerca=inp('nt-cerca','','search',{'aria-describedby':'nt-cerca-aiuto'});
  var aiuto=E('span',{class:'mut',id:'nt-cerca-aiuto',text:'Scrivi almeno 2 lettere del nome o dell’azienda, poi premi Cerca o Invio. I risultati sono i clienti dell’attività scelta.'});
  var annuncio=E('div',{class:'sr',role:'status','aria-live':'polite',id:'nt-cl-annuncio'});
  function annunciaRicerca(t){annuncio.textContent='';setTimeout(function(){annuncio.textContent=t;},40);}
  function cercaCliente(){
    var q=cerca.value.trim();
    if(q.length<2){avviso('Scrivi almeno 2 lettere',true);annunciaRicerca('Scrivi almeno 2 lettere per cercare un cliente');return;}
    api('/clienti',{q:q,business:bsel.value,limite:8}).then(function(d){
      esiti.textContent='';
      if(!d.clienti.length){esiti.appendChild(E('div',{class:'mut',text:'Nessun cliente trovato nell’attività scelta'}));annunciaRicerca('Nessun cliente trovato nell’attività scelta');return;}
      d.clienti.forEach(function(c){esiti.appendChild(btn(c.nome+(c.azienda?' · '+c.azienda:''),function(){scegliCliente(c);},'sm'));});
      annunciaRicerca(d.clienti.length===1?'1 cliente trovato':d.clienti.length+' clienti trovati');
    }).catch(fallita);
  }
  cerca.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();cercaCliente();}});
  var corpo=E('div',{class:'campi'},[
    campo('Attività',bsel),campo('Priorità',sel('nt-prio',['normale','urgente','alta','bassa'].map(function(x){return [x,PR[x]];}),'normale')),
    campo('Oggetto',inp('nt-ogg','','text',{maxlength:'300'}),'l'),campo('Descrizione',E('textarea',{id:'nt-txt',maxlength:'8000'}),'l'),
    E('div',{class:'f l'},[E('label',{for:'nt-cerca',text:'Cliente'}),E('div',{class:'row'},[E('div',{class:'sp'},cerca),btn('Cerca',cercaCliente,'sm','cerca')]),aiuto,annuncio,esiti,clienteNome]),
    campo('Piano SLA',psel),campo('Assegna a',sel('nt-ass',assegnatariOpz(),'','Nessuno')),
    E('label',{class:'ck l'},[E('input',{type:'checkbox',id:'nt-bozza'}),'Salva come bozza (lo SLA parte quando lo apri)'])
  ]);
  modale('Nuovo ticket',corpo,[{testo:'Annulla'},{testo:'Apri ticket',pri:true,fn:function(){
    var b={business:val('nt-bus'),oggetto:val('nt-ogg'),priorita:val('nt-prio')};
    if(!b.business||!b.oggetto){avviso('Servono attività e oggetto',true);return;}
    if(val('nt-txt'))b.testo=val('nt-txt');if(val('nt-piano'))b.piano_sla=val('nt-piano');if(val('nt-ass'))b.assegnato_a=val('nt-ass');
    if(clienteId)b.cliente_task_id=clienteId;if(spunta('nt-bozza'))b.stato='bozza';
    chiama('POST','/ticket',b).then(function(r){
      chiudiModale();avviso(r.avvisi&&r.avvisi.length?'Ticket aperto, ma il collegamento di cliente o pacchetto non è riuscito: ripetilo dalla scheda':'Ticket aperto',!!(r.avvisi&&r.avvisi.length));
      S.t.vista='tutti';return aggiornaTutto().then(function(){selezionaTicket(r.ref);});
    }).catch(fallita);
  }}]);
}

// ---------------------------------------------------------------- area di lavoro del ticket
function apriTicket(ref){
  var ws=$('#ws');if(!ws)return;
  S.t.aperto=ref;evidenzia();
  ws.className='ws vuota';ws.textContent='';ws.appendChild(E('div',{class:'skel b'}));
  return Promise.all([api('/ticket/'+enc(ref)),api('/ticket/'+enc(ref)+'/conversazione').catch(function(e){return {errore:e.message};})]).then(function(r){
    if(S.t.aperto!==ref)return;
    disegnaAreaTicket(r[0],r[1]);
  }).catch(function(e){ws.textContent='';ws.appendChild(E('div',{class:'err'},e.message||String(e)));});
}
var KV_SEQ=0;
/** Elenco etichetta/valore (dl); un campo modificabile nel valore prende l'etichetta come nome accessibile. */
function kv(righe){
  var dl=E('dl',{class:'kv'});
  righe.forEach(function(r){
    if(!r)return;
    var id='kv'+(++KV_SEQ),dt=E('dt',{id:id,text:r[0]}),dd=E('dd',null,r[1]);
    var c=r[1]&&r[1].matches&&r[1].matches('select,input,textarea')?r[1]:null;
    if(c)c.setAttribute('aria-labelledby',id);
    dl.appendChild(dt);dl.appendChild(dd);
  });
  return dl;
}
function slaBlocco(etichetta,scadenza,fatto,piano){
  if(fatto)return E('div',{class:'sla verde'},[I('fatto'),etichetta,E('b',{text:fatto})]);
  if(!scadenza)return E('div',{class:'sla'},[I('orologio'),etichetta,E('b',{text:piano==='nessuno'?'senza SLA':'-'})]);
  var ms=new Date(scadenza).getTime()-Date.now();
  return E('div',{class:'sla '+(ms<0?'rosso':ms<4*3600e3?'ambra':'')},[I('orologio'),etichetta,E('b',{text:ms<0?'scaduta da '+durata(ms):'entro '+durata(ms)})]);
}
/** Saldo di un pacchetto ore: "ore acquistate, minuti usati, residui" (il saldo negativo si mostra com'è). */
function testoSaldo(p){
  if(!p)return '';
  if(!p.saldo)return p.nome+' · saldo non disponibile';
  var s=p.saldo,res=s.minuti_residui;
  return p.nome+' · '+num(s.ore_acquistate)+' h acquistate, '+num(s.minuti_usati)+' min usati, '+(res<0?'oltre il pacchetto di '+num(-res):num(res))+' min '+(res<0?'':'residui');
}
function disegnaAreaTicket(t,conv){
  var ws=$('#ws'),puoS=puo('ticketScrive'),ref=t.ref;
  ws.className='ws';ws.textContent='';
  var chiuso=t.stato==='risolto'||t.stato==='chiuso',bozza=t.stato==='bozza';
  var chiudiWs=btn('',function(){S.t.aperto=null;history.replaceState(null,'',hashTicket());evidenzia();ws.className='ws vuota';ws.textContent='';ws.appendChild(vuoto('Nessun ticket selezionato','','ticket'));},'ghost ic sm','chiudi','Chiudi il ticket');
  var head=E('div',{class:'head'},[
    E('div',{class:'row'},[E('h2',{text:t.oggetto}),E('span',{class:'sp'}),chiudiWs]),
    E('div',{class:'row w'},[stDot(t.stato),prio(t.priorita),tag(t.business?nomeBiz(t.business):'attività sconosciuta','blu'),E('span',{class:'mut',text:t.ref+' · aperto '+fa(t.aperto_il)}),E('span',{class:'sp'}),
      puoS&&bozza?btn('Apri il ticket',function(){modificaTicket(ref,{stato:'aperto'},'Ticket aperto: lo SLA è partito');},'sm pri','piu'):null,
      puoS&&!bozza&&!t.assegnato_a?btn('Assegna a me',function(){modificaTicket(ref,{assegnato_a:io()},'Assegnato a te');},'sm pri','utente'):null,
      puoS&&!chiuso&&!bozza?btn('Risolvi',function(){modificaTicket(ref,{stato:'risolto'},'Ticket risolto');},'sm','fatto'):null,
      puoS&&chiuso?btn('Riapri',function(){modificaTicket(ref,{stato:'aperto'},'Ticket riaperto');},'sm','riapri'):null])
  ]);
  var thread=E('div',{class:'thread'});
  annuncia('Ticket aperto: '+t.oggetto,false);
  if(conv.errore)thread.appendChild(E('div',{class:'err',role:'alert'},['Non riesco a leggere i commenti: '+conv.errore]));
  else if(!conv.messaggi.length)thread.appendChild(vuoto('Nessun commento','I commenti interni della task di ClickUp compaiono qui. In questa versione non c’è l’invio di email al cliente.','conversazione'));
  else conv.messaggi.forEach(function(m){
    thread.appendChild(E('div',{class:'msg nt'},[
      av(m.autore||'Staff','g'),
      E('div',{class:'bd'},[E('div',{class:'mh'},[E('b',{text:m.autore||'Staff'}),' · '+data(m.quando)+' · commento interno']),E('div',{class:'tx',text:m.testo||''})])
    ]));
  });
  var conv2=E('div',{class:'conv'},[head,thread]);
  if(puoS)conv2.appendChild(composer(t));
  // proprietà
  var prop=E('div',{class:'prop'});
  function cambio(id,opz,corrente,campoApi,disabil){
    var s=sel(id,opz,corrente);if(disabil||!puoS)s.setAttribute('disabled','');
    s.addEventListener('change',function(){var m={};m[campoApi]=s.value;modificaTicket(ref,m,'Salvato');});
    return s;
  }
  prop.appendChild(E('section',null,[E('h3',{text:'SLA'}),bozza?E('div',{class:'mut',text:'Bozza: lo SLA parte quando il ticket viene aperto e non conta nei ritardi.'}):E('div',null,[
    slaBlocco('Prima risposta',t.scade_prima_risposta,t.preso_in_carico?'presa in carico':null,t.piano_sla),slaBlocco('Risoluzione',t.scade_risoluzione,t.risolto_il?data(t.risolto_il):null,t.piano_sla),
    t.piano_non_valido?E('div',{class:'mut',text:'Il piano scritto sul ticket non esiste tra i piani di questa attività: nessuna scadenza calcolata.'}):null
  ])]));
  var assOpz=assegnatariOpz();
  if(t.assegnato_a&&!assOpz.some(function(u){return u[0]===t.assegnato_a;}))assOpz=assOpz.concat([[t.assegnato_a,t.assegnato_a]]);
  var minuti=inp('p-min',t.minuti_telefono==null?'':t.minuti_telefono,'number',{min:'0',max:'100000',step:'1'});
  if(!puoS)minuti.setAttribute('disabled','');
  minuti.addEventListener('change',function(){modificaTicket(ref,{minuti_telefono:minuti.value===''?null:Number(minuti.value)},'Salvato');});
  var pacchetti=(t.pacchetti_cliente||[]).slice();
  if(t.pacchetto&&!pacchetti.some(function(x){return x.id===t.pacchetto.id;}))pacchetti.push(t.pacchetto);
  var pacSel=sel('p-pac',pacchetti.map(function(x){return [x.id,x.nome];}),t.pacchetto_id||'','Nessun pacchetto');
  if(!puoS||!t.cliente)pacSel.setAttribute('disabled','');
  pacSel.addEventListener('change',function(){modificaTicket(ref,{pacchetto_id:pacSel.value||null},'Salvato');});
  prop.appendChild(E('section',null,[E('h3',{text:'Gestione'}),kv([
    ['Stato',cambio('p-st',Object.keys(ST).map(function(k){return [k,ST[k]];}),t.stato,'stato')],
    ['Priorità',cambio('p-pr',Object.keys(PR).map(function(k){return [k,PR[k]];}),t.priorita,'priorita')],
    ['Assegnato a',cambio('p-as',assOpz,t.assegnato_a||'','assegnato_a')],
    ['Piano SLA',(function(){var s=sel('p-pi',pianiTicket([t.business]),t.piano_sla||'');if(!puoS||!t.business)s.setAttribute('disabled','');s.addEventListener('change',function(){modificaTicket(ref,{piano_sla:s.value||null},'Piano aggiornato, scadenze ricalcolate');});return s;})()],
    ['Minuti di telefono',minuti],
    ['Pacchetto ore',pacSel]
  ]),t.pacchetto?E('div',{class:'mut',text:testoSaldo(t.pacchetto)}):(t.cliente&&!pacchetti.length?E('div',{class:'mut',text:'Il cliente non ha pacchetti ore attivi.'}):null)]));
  var cl=t.cliente;
  var altri=E('div',{id:'p-altri'});
  prop.appendChild(E('section',null,[E('h3',{text:'Cliente'}),kv([
    ['Nome',cl?E('a',{href:'#/crm/clienti/'+enc(cl.clickup_task_id),text:cl.nome||'Apri la scheda'}):(t.cliente_nome||'Nessun cliente collegato')],
    cl?['Email',cl.email||'-']:null
  ]),altri]));
  if(cl)api('/ticket',{cliente:cl.clickup_task_id,limite:6}).then(function(d){
    var altro=d.ticket.filter(function(x){return x.ref!==ref;});
    if(!altro.length)return;
    altri.appendChild(E('div',{class:'cap',text:'Altri ticket del cliente'}));
    altro.slice(0,5).forEach(function(x){altri.appendChild(E('div',{class:'li'},[E('div',{class:'tt'},[E('a',{href:'#/ticket/'+enc(x.ref),text:x.oggetto,on:{click:function(e){e.preventDefault();selezionaTicket(x.ref);}}}),E('span',{text:(ST[x.stato]||x.stato)+' · '+fa(x.aperto_il)})])]));});
  }).catch(function(){});
  prop.appendChild(E('section',null,[E('h3',{text:'Dettagli'}),kv([
    ['Riferimento',t.ref],['Dove vive','nella lista Ticket di ClickUp'],
    ['Aperto',data(t.aperto_il)],['Risolto',data(t.risolto_il)],
    ['Scadenze',t.scadenze_scritte?'scritte in ClickUp con data e ora':'calcolate adesso dalla creazione (si scrivono in ClickUp alla prima modifica)'],
    t.inizio_approssimato?['Inizio dello SLA','stimato dalla creazione: se il ticket era una bozza aperta in ClickUp, l’apertura vera potrebbe essere più tardi']:null
  ])]));
  ws.appendChild(conv2);ws.appendChild(prop);
  var th=$('.thread',ws);if(th)th.scrollTop=th.scrollHeight;conv2.scrollTop=conv2.scrollHeight;
}
/** Prima versione (#126): le risposte sono commenti interni della task, nessuna email al cliente. */
function composer(t){
  var ref=t.ref;
  var area=E('textarea',{id:'r-testo',maxlength:'8000','aria-label':'Commento interno',placeholder:'Commento interno, visibile solo allo staff (resta nella task di ClickUp)…'});
  var box=E('div',{class:'comp nota'});
  var rapide=E('select',{id:'r-rapide','aria-label':'Risposte rapide'},[E('option',{value:'',text:'Testi pronti…'})].concat((S.risposte||[]).filter(function(x){return !x.business||x.business===t.business;}).map(function(x){return E('option',{value:x.id,text:x.nome});})));
  rapide.addEventListener('change',function(){
    var r=(S.risposte||[]).filter(function(x){return String(x.id)===rapide.value;})[0];
    if(r){area.value=(area.value?area.value+'\n':'')+sostituisciSegnaposto(r.testo,t);area.focus();}
    rapide.value='';
  });
  function invia(risolvi){
    var testo=area.value.trim();if(!testo){avviso('Scrivi un commento',true);return;}
    chiama('POST','/ticket/'+enc(ref)+'/messaggi',{testo:testo,interno:true}).then(function(){
      if(risolvi)return chiama('PATCH','/ticket/'+enc(ref),{stato:'risolto'});
    }).then(function(){avviso(risolvi?'Commento aggiunto, ticket risolto':'Commento aggiunto');return aggiornaTutto();}).then(function(){apriTicket(ref);}).catch(fallita);
  }
  box.appendChild(E('div',{class:'col'},[area,E('div',{class:'row w'},[rapide,E('span',{class:'sp'}),btn('Commenta e risolvi',function(){invia(true);},'','fatto'),btn('Aggiungi commento',function(){invia(false);},'pri','invia')])]));
  return box;
}
`;

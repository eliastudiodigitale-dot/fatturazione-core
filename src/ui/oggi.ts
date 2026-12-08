// Pagina "Oggi" (cruscotto unico, #51 e #52: griglia fissa a 12 colonne senza scorrimento, widget con lo stesso guscio) e "Report" (analisi di dettaglio con confronto sul periodo precedente).
// Il guscio dei widget sta in widget.ts, i grafici (linee, ciambella, minigrafico) in grafici.ts. Niente dati di esempio: tutto arriva dall'API.
export const OGGI = String.raw`
function tonoPct(p){return p==null?'':p>=90?'':p>=70?'amb':'red';}
function barreOr(righe,mappa){
  if(!righe||!righe.length)return vuoto('Nessun dato nel periodo','','report');
  var max=Math.max.apply(null,righe.map(function(r){return r.n;}))||1;
  return E('div',null,righe.map(function(r){
    var i=E('i');i.style.width=Math.round(r.n/max*100)+'%';
    return E('div',{class:'hb'},[E('span',{text:mappa&&mappa[r.voce]?mappa[r.voce]:r.voce}),E('span',{class:'b'},i),E('span',{class:'n',text:num(r.n)})]);
  }));
}
/** Card numero: titolo, valore, differenza sul periodo precedente e minigrafico. migliore = 'alto' | 'basso' (per colorare la differenza). */
function kpiCard(o){
  var el=E(o.vai?'button':'div',{class:'kpi',type:o.vai?'button':null,on:o.vai?{click:o.vai}:{}});
  el.appendChild(E('div',{class:'k'},[o.icona?E('span',{class:'ib '+(o.tono||'')},I(o.icona,'s')):null,o.titolo]));
  var v=E('div',{class:'v '+(o.rosso?'red':'')+(o.valoreNum===0&&o.zero?' zero':'')});
  if(typeof o.valoreNum==='number')contaSu(v,o.valoreNum,o.fmt);else v.textContent=o.valore==null?'–':o.valore;
  el.appendChild(v);
  var d=E('div',{class:'d'});
  if(o.cur!=null&&o.prev!=null&&o.prev!==0){
    var p=Math.round((o.cur-o.prev)/Math.abs(o.prev)*100),buono=o.migliore==='basso'?p<=0:p>=0;
    d.appendChild(E('span',{class:'dl '+(p===0?'':buono?'su':'giu')},[I(p>=0?'su':'giu-trend','s'),(p>0?'+':'')+p+'%']));d.appendChild(T('vs periodo precedente'));
  }else if(o.sotto)d.appendChild(T(o.sotto));
  el.appendChild(d);
  if(o.spark&&o.spark.length>1)el.appendChild(spark(o.spark,o.coloreSpark));
  return el;
}
/** Apre Fatturazione già filtrata (i filtri di Report restano). */
function vaiFatture(filtro){var rep=S.f.rep;S.f=Object.assign({anno:''},filtro);if(rep)S.f.rep=rep;vai('fatture');}
/** Apre Ticket filtrata per stato (#/ticket?stato=...); l'attività è quella scelta in alto. Gli stati sconosciuti non fanno nulla. */
function vaiTicketStato(stato){
  var v=statiDaQuery(stato);
  if(!v)return;
  S.t.vista='tutti';vai(conQuery('ticket',{stato:v}));
}
/** Primo e ultimo giorno del mese m (1-12) dell'anno, in AAAA-MM-GG: i filtri "Dal" e "Al" di Fatturazione. */
function intervalloMese(anno,m){return {da:anno+'-'+pad2(m)+'-01',a:anno+'-'+pad2(m)+'-'+pad2(new Date(Date.UTC(anno,m,0)).getUTCDate())};}
/** Apre Fatturazione sulle fatture del mese (indice base 1) di quell'anno; l'attività è quella scelta in alto. */
function vaiFattureMese(anno,m){var r=intervalloMese(anno,m);vaiFatture({tipo:'fattura',da:r.da,a:r.a});}
function giorniFa(n){return new Date(Date.now()-n*864e5).toISOString().slice(0,10);}
/** Differenza in percentuale rispetto a un valore precedente (null se non confrontabile). migliore = 'alto' | 'basso'. */
function dlDelta(cur,prev,migliore){
  if(cur==null||prev==null||prev===0)return null;
  var p=Math.round((cur-prev)/Math.abs(prev)*100),buono=migliore==='basso'?p<=0:p>=0;
  return E('span',{class:'dl '+(p===0?'':buono?'su':'giu')},[p===0?null:I(p>0?'su':'giu-trend','s'),(p>0?'+':'')+p+'%']);
}

// ---------------------------------------------------------------- Oggi: griglia fissa a 12 colonne, senza scorrimento su desktop (#52); ogni widget ha lo stesso guscio (wg, in widget.ts)
var GRAV={red:0,amb:1,blu:2};
function giorniOggi(){var g=pref('oggi.giorni','30');return g==='7'||g==='90'?g:'30';}
function orario(iso){return new Date(iso).toLocaleTimeString('it-IT',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Rome'});}
/** Voci "da risolvere": una per tipo di problema. g = gruppo (tk, att, fat, pag); tono red | amb | blu; chip = testo breve; corto = testo del delta. */
function vociOggi(D){
  var F=D.fatturazione,v=[];
  function voce(g,k,n,tono,chip,corto,titolo,vai0){v.push({id:g+':'+k,g:g,n:n||0,tono:tono,chip:chip,corto:corto,titolo:titolo,vai:vai0});}
  var apriMie=function(){S.a={stato:'aperte',solo_mie:true};vai('crm/dafare');};
  voce('tk','scaduti',D.sla_scaduti.n,'red','SLA scaduti','scaduti','Ticket con SLA scaduto',function(){S.t.vista='sla_scaduti';vai('ticket');});
  voce('tk','rischio',D.sla_a_rischio.n,'amb','SLA a rischio','a rischio','Ticket con SLA a rischio (entro 4 ore)',function(){S.t.vista='sla_rischio';vai('ticket');});
  voce('tk','prendere',D.ticket_da_prendere.n,'blu','da prendere','da prendere','Ticket aperti e senza assegnatario',function(){S.t.vista='da_prendere';vai('ticket');});
  voce('att','scadute',D.attivita.scadute,'red','scadute','scadute','Mie attività scadute',apriMie);
  voce('att','oggi',D.attivita.n-D.attivita.scadute,'amb','di oggi','di oggi','Mie attività di oggi',apriMie);
  voce('att','ferme',D.trattative_ferme.n,'amb','trattative ferme','ferme','Trattative senza novità da più di '+D.trattative_ferme.giorni+' giorni',function(){vai('crm/trattative');});
  if(F){
    var rv=F.riservati_vecchi,df=F.da_fatturare,nt=F.pagamento_non_tracciato;
    voce('fat','bloccati',rv.n,'red','bloccati','bloccati','Documenti riservati da oltre '+rv.ore+' ore e mai creati',function(){vaiFatture({stato:'riservato',ordine:'vecchi'});});
    voce('fat','mancanti',F.buchi_numerazione?F.buchi_numerazione.n:0,'red','numeri mancanti','mancanti','Numeri saltati dal servizio');
    voce('fat','eventi',F.eventi_non_elaborati?F.eventi_non_elaborati.n:0,'amb','eventi in sospeso','in sospeso','Eventi non elaborati, fermi da oltre '+(F.eventi_non_elaborati?F.eventi_non_elaborati.ore:1)+' ora');
    voce('fat','fatturare',df.n,'amb','da fatturare','da fatturare','Proforme senza fattura da oltre '+df.giorni+' giorni',function(){vaiFatture({tipo:'proforma',stato:'creato,inviato_sdi,consegnato',da:giorniFa(365),a:giorniFa(df.giorni),ordine:'vecchi'});});
    var ps=F.pagamenti_scaduti||{n:0};
    voce('pag','incassare',nt.n,'amb','da incassare','da incassare','Fatture da incassare: ultimi '+nt.giorni+' giorni',function(){vaiFatture({tipo:'fattura',pagamento:'da_pagare,scaduta',da:giorniFa(nt.giorni),ordine:'recenti'});});
    voce('pag','scadute',ps.n,'red','scadute','scadute','Pagamenti scaduti',function(){vaiFatture({tipo:'fattura',pagamento:'scaduta',ordine:'vecchi'});});
  }
  return v;
}

// ---- riquadri "Da risolvere" (riga A). Il filtro della coda e' S.oggi.filtro: id di un gruppo (tk, att, fat, pag) o di una sola voce (tk:scaduti, ...).
var GRUPPO_API={tk:'ticket',att:'attivita',fat:'fatturazione',pag:'pagamenti'};
function gruppoDi(f){return f?String(f).split(':')[0]:null;}
/** Imposta il filtro della coda (null lo toglie; lo stesso id due volte lo toglie) e avvisa chi ascolta con l'evento oggi:filtro. */
function impostaFiltro(id){
  S.oggi.filtro=(!id||S.oggi.filtro===id)?null:id;
  segnaFiltro();
  document.dispatchEvent(new CustomEvent('oggi:filtro',{detail:{filtro:S.oggi.filtro}}));
}
function segnaFiltro(){
  var f=S.oggi.filtro,gr=gruppoDi(f);
  $$('.oggi-grid .tl').forEach(function(el){
    var g=el.getAttribute('data-g');
    el.classList.toggle('on',g===gr);
    var b=$('.tl-b',el);if(b)b.setAttribute('aria-pressed',f===g?'true':'false');
    $$('.tl-mb',el).forEach(function(m){m.setAttribute('aria-pressed',m.getAttribute('data-v')===f?'true':'false');});
  });
}
function tipTessera(el,nome,voci){
  function mostra(cx,cy){tipMostra({titolo:nome,righe:voci.map(function(x){return {classe:x.n>0?(x.tono==='blu'?'acc':x.tono):'gry',nome:x.titolo,valore:num(x.n)};})},cx,cy);}
  el.addEventListener('pointerenter',function(ev){mostra(ev.clientX,ev.clientY);});
  el.addEventListener('pointermove',function(ev){mostra(ev.clientX,ev.clientY);});
  el.addEventListener('pointerleave',tipRilascia);
  el.addEventListener('focusin',function(){var r=el.getBoundingClientRect();mostra(r.left+48,r.bottom+40);});
  el.addEventListener('focusout',tipNascondi);
}
/** Riquadro di un gruppo. g = {id, nome, n (totale senza doppioni, dall'API), voci}; si ridisegna con el.disegna() quando cambiano i numeri. */
function tessera(g,i,cls){
  var el=E('div',{class:'tl '+cls,'data-g':g.id});
  g.indice=i;
  disegnaTessera(el,g,true);
  el.disegna=function(){disegnaTessera(el,g,false);};
  tipTessera(el,g.nome,g.voci);
  return el;
}
function disegnaTessera(el,g,anima){
  var fa=document.activeElement,rif=fa&&el.contains(fa)?(fa.getAttribute('data-v')||'g'):null;
  el.textContent='';
  var voci=g.voci.slice().sort(function(a,b){return GRAV[a.tono]-GRAV[b.tono]||b.n-a.n;});
  var attive=voci.filter(function(x){return x.n>0;});
  var tot=g.n,peggiore=attive[0]||null;
  var tono=peggiore&&peggiore.tono!=='blu'?peggiore.tono:'';
  var vaiG=function(){var x=attive.concat(voci).filter(function(y){return y.vai;})[0];if(x)x.vai();};
  var f=S.oggi.filtro;
  el.classList.toggle('on',gruppoDi(f)===g.id);
  var numEl=E('span',{class:'tl-v num '+tono});if(anima)contaSu(numEl,tot);else numEl.textContent=num(tot);
  var b=E('button',{type:'button',class:'tl-b','data-v':'g','aria-pressed':f===g.id?'true':'false','aria-label':g.nome+': '+(tot?tot+' da risolvere. Filtra la coda (tasto '+(g.indice+1)+')':'tutto in ordine'),title:'Doppio clic per aprire',on:{click:function(){impostaFiltro(g.id);},dblclick:vaiG}},[
    E('span',{class:'tl-c'},[E('span',{class:'cap',text:g.nome}),E('kbd',{text:String(g.indice+1)})]),
    E('span',{class:'tl-n'},[numEl,tot&&peggiore?E('span',{class:'tl-d '+tono,text:peggiore.n+' '+peggiore.corto}):null]),
    tot?null:E('span',{class:'tl-ok'},[I('ok','s'),'Tutto in ordine'])
  ]);
  el.appendChild(b);
  // il delta accanto al numero e' la voce peggiore; sotto, al massimo 2 altre voci (pulsanti: filtrano la coda sulla sola voce) piu' "+n"
  var resto=attive.slice(1),extra=resto.length-2;
  if(tot&&resto.length)el.appendChild(E('div',{class:'tl-mv'},resto.slice(0,2).map(function(x,j){
    return E('button',{type:'button',class:'tl-mb','data-v':x.id,'aria-pressed':f===x.id?'true':'false','aria-label':x.n+' '+x.chip+'. Filtra la coda solo su questa voce',title:x.titolo,on:{click:function(){impostaFiltro(x.id);}}},[E('b',{text:num(x.n)}),' '+x.chip,extra>0&&j===1?E('span',{class:'tl-plus',text:' +'+extra}):null]);
  })));
  el.appendChild(E('button',{type:'button',class:'btn ghost ic wg-btn tl-go','aria-label':'Apri '+g.nome,title:'Apri',on:{click:vaiG}},I('apri','s')));
  if(rif){var t=rif==='g'?$('.tl-b',el):$('[data-v="'+rif+'"]',el);if(t)t.focus({preventScroll:true});}
}
function ridisegnaTessere(){$$('.oggi-grid .tl').forEach(function(el){if(el.disegna)el.disegna();});}

// ---- coda "Da fare adesso" (riga B): elenco unito delle righe gia' restituite da /oggi, per gravita' e poi per scadenza, con azioni in linea
/** Fine della giornata di domani a Roma, come ISO con l'offset di Roma (calcolato sul client). */
function fineDomaniRoma(){
  var p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()).split('-').map(Number);
  var d=new Date(Date.UTC(p[0],p[1]-1,p[2]+1,12));
  var off=new Intl.DateTimeFormat('en',{timeZone:'Europe/Rome',timeZoneName:'longOffset'}).formatToParts(d).filter(function(x){return x.type==='timeZoneName';})[0].value.replace('GMT','')||'+00:00';
  return d.toISOString().slice(0,10)+'T23:59:59'+off;
}
var COME_BUCO='Nella sequenza del servizio manca un numero: nessun documento lo usa. Apri Fatturazione sull’anno e sul tipo indicati e controlla se il numero è stato usato fuori dal servizio. Un numero non si riassegna mai: annota il motivo del salto per il commercialista.';
var COME_EVENTO='Il servizio ha ricevuto questo evento ma non l’ha ancora elaborato. Di solito si risolve da solo al giro successivo; se resta qui, controlla gli avvisi sulle anomalie e i log del servizio, poi chiedi al fornitore di inviare di nuovo l’evento.';
/** Riga della coda per un ticket (le stesse colonne arrivano da /oggi e da /ticket). grav: 0 scaduto, 1 a rischio, 2 da prendere. */
function rigaTicket(t,grav){
  var s=statoSla(t),nx=t.prima_risposta_il?t.scade_risoluzione:t.scade_prima_risposta;
  return {k:'T'+t.ref,tipo:'ticket',ref:t.ref,assegnato:t.assegnato_a||'',cliente_task_id:t.cliente_task_id||'',grav:grav,quando:nx?new Date(nx).getTime():null,icona:'ticket',titolo:t.oggetto,cliente:t.cliente_nome||t.cliente_email||'',scad:s?s.corto:'da assegnare',scadTono:s?s.tono:'',business:t.business,vai:function(){S.t.vista='tutti';vai('ticket/'+enc(t.ref));}};
}
/** Voci di "Da risolvere" in cui rientra un ticket, ricavate dai suoi indicatori (stessa logica delle tre liste del servizio). */
function vociTicket(t){
  var v=[];
  if(t.stato==='risolto'||t.stato==='chiuso')return v;
  if(t.sla_risposta_scaduta||t.sla_risoluzione_scaduta)v.push('tk:scaduti');else if(t.sla_a_rischio)v.push('tk:rischio');
  if(t.stato==='aperto'&&!t.assegnato_a)v.push('tk:prendere');
  return v;
}
/** Ordine della coda: gravita', poi scadenza (senza scadenza in fondo). */
function ordinaRighe(righe){
  righe.sort(function(a,b){return a.grav-b.grav||(a.quando==null)-(b.quando==null)||(a.quando||0)-(b.quando||0);});
  return righe;
}
function codaOggi(D){
  var righe=[],visti={},F=D.fatturazione;
  /** Aggiunge le righe di una lista. voce = id della voce di Da risolvere: lo stesso elemento in due liste compare una volta sola e conserva tutte le voci. */
  function lista(l,voce,mappa){
    if(!l)return;
    (l.righe||[]).forEach(function(x){
      var r=mappa(x);r.voci=[voce];
      if(visti[r.k]!==undefined){
        var e=righe[visti[r.k]];
        if(e.voci.indexOf(voce)<0)e.voci.push(voce);
        if(r.grav<e.grav){r.voci=e.voci;righe[visti[r.k]]=r;}
        return;
      }
      visti[r.k]=righe.length;righe.push(r);
    });
  }
  function tk(grav){return function(t){return rigaTicket(t,grav);};}
  function doc(grav,icona,quale){return function(d){
    return {k:'D'+d.ref,tipo:'documento',ref:d.ref,grav:grav,quando:new Date(d.data_riserva).getTime(),icona:icona,titolo:(d.tipo==='fattura'?'Fattura ':'Proforma ')+d.numero+'/'+d.anno,cliente:d.cliente_nome||'',scad:quale(d),scadTono:'',business:d.business,vai:function(){vai('fatture/'+enc(d.ref));}};
  };}
  lista(D.sla_scaduti,'tk:scaduti',tk(0));
  lista(D.sla_a_rischio,'tk:rischio',tk(1));
  lista(D.ticket_da_prendere,'tk:prendere',tk(2));
  lista(D.attivita,'att:oggi',function(x){
    return {k:'A'+x.id,tipo:'attivita',id:x.id,scadenzaIso:x.scadenza||null,cliente_task_id:x.cliente_task_id||'',grav:x.scaduta?0:1,quando:x.scadenza?new Date(x.scadenza).getTime():null,icona:'attivita',titolo:x.titolo,cliente:x.cliente_nome||'',scad:x.scadenza?(x.scaduta?'scaduta ':'scade ')+fa(x.scadenza):'',scadTono:x.scaduta?'rosso':'',business:x.business,voceFissa:x.scaduta?'att:scadute':'att:oggi',vai:function(){if(x.cliente_task_id)vai('crm/clienti/'+enc(x.cliente_task_id));else vai('crm/dafare');}};
  });
  lista(D.trattative_ferme,'att:ferme',function(o){
    return {k:'O'+o.id,tipo:'trattativa',assegnato:o.assegnato_a||'',cliente_task_id:o.cliente_task_id||'',grav:1,quando:null,icona:'trattativa',titolo:o.titolo,cliente:o.cliente_nome||o.prospect||'',scad:(FASI[o.fase]||'')+' · ferma',scadTono:'',business:o.business,vai:function(){vai('crm/trattative');}};
  });
  if(F){
    lista(F.riservati_vecchi,'fat:bloccati',doc(0,'documento',function(d){return 'riservato '+fa(d.data_riserva);}));
    lista(F.buchi_numerazione,'fat:mancanti',function(x){return {k:'B'+x.tipo+x.anno+'-'+x.numero,tipo:'info',come:{titolo:'Numero mancante',testo:COME_BUCO},grav:0,quando:null,icona:'attenzione',titolo:(x.tipo==='fattura'?'Fattura ':'Proforma ')+x.anno+', numero '+x.numero+' mancante',cliente:'',scad:'numerazione',scadTono:'rosso',business:'',vai:function(){vaiFatture({tipo:x.tipo,anno:String(x.anno)});}};});
    lista(F.eventi_non_elaborati,'fat:eventi',function(x){return {k:'E'+x.fonte+x.evento_id,tipo:'info',come:{titolo:'Evento non elaborato',testo:COME_EVENTO},grav:1,quando:new Date(x.ricevuto_il).getTime(),icona:'attenzione',titolo:'Evento '+x.fonte+' non elaborato',cliente:'',scad:'ricevuto '+fa(x.ricevuto_il),scadTono:'',business:'',vai:null};});
    lista(F.da_fatturare,'fat:fatturare',doc(1,'documento',function(d){return 'emessa '+fa(d.data_riserva);}));
    lista(F.pagamenti_scaduti,'pag:scadute',doc(0,'euro',function(d){return 'scaduta · '+d.fonte+' · '+giorno(d.data_riserva);}));
    lista(F.pagamento_non_tracciato,'pag:incassare',doc(1,'euro',function(d){return d.fonte+' · '+giorno(d.data_riserva);}));
  }
  righe.forEach(function(r){if(r.voceFissa)r.voci=[r.voceFissa];});
  return ordinaRighe(righe);
}
/**
 * Azioni di una riga (da permessi e tipo). Con fai/annulla l'azione cambia dati (aggiornamento ottimistico + Annulla); con apri/come no.
 * breve = etichetta corta del pulsante; tasto = scorciatoia; effetto(r) = {voci, assegnato?}: come cambia la riga (quali voci di Da risolvere restano).
 * "Assegna a me" risolve solo la voce tk:prendere: se la riga ne ha altre (SLA scaduto o a rischio) resta, solo senza quel pulsante.
 */
function azioniRiga(r){
  var a=[],sc=puo('ticketScrive'),cr=puo('crmScrive');
  function cliente(){if(r.cliente_task_id)a.push({id:'cliente',testo:'Apri cliente',breve:'Cliente',icona:'azienda',tasto:'c',apri:function(){vai('crm/clienti/'+enc(r.cliente_task_id));}});}
  function tutte(){return {voci:[]};}
  if(r.tipo==='ticket'){
    if(sc&&r.assegnato.toLowerCase()!==String(io()).toLowerCase())a.push({id:'assegna',testo:'Assegna a me',breve:'Prendi',icona:'utente',tasto:'a',msg:'Ticket assegnato a te',
      effetto:function(x){return {voci:x.voci.filter(function(id){return id!=='tk:prendere';}),assegnato:io()};},
      fai:function(){return chiama('PATCH','/ticket/'+enc(r.ref),{assegnato_a:io()});},
      annulla:function(prima){return chiama('PATCH','/ticket/'+enc(r.ref),{assegnato_a:prima.assegnato});}});
    a.push({id:'apri',testo:'Apri ticket',breve:'Apri',icona:'ticket',apri:r.vai});
    cliente();
  }else if(r.tipo==='attivita'){
    if(cr){
      a.push({id:'fatta',testo:'Segna fatta',breve:'Fatta',icona:'fatto',tasto:'x',msg:'Attività segnata come fatta',effetto:tutte,fai:function(){return chiama('PATCH','/attivita/'+r.id,{completata:true});},annulla:function(){return chiama('PATCH','/attivita/'+r.id,{completata:false});}});
      a.push({id:'rimanda',testo:'Rimanda a domani',breve:'Rimanda',icona:'calendario',msg:'Attività rimandata a domani',effetto:tutte,fai:function(){return chiama('PATCH','/attivita/'+r.id,{scadenza:fineDomaniRoma()});},annulla:function(){return chiama('PATCH','/attivita/'+r.id,{scadenza:r.scadenzaIso});}});
    }
    cliente();
  }else if(r.tipo==='trattativa'){
    a.push({id:'apri',testo:'Apri trattativa',breve:'Apri',icona:'trattativa',apri:r.vai});
    cliente();
  }else if(r.tipo==='documento'){
    a.push({id:'apri',testo:'Apri documento',breve:'Apri',icona:'documento',apri:r.vai});
    var v0=S.oggi.q&&S.oggi.q.voci[r.voci[0]];
    if(v0&&v0.vai)a.push({id:'elenco',testo:'Apri elenco filtrato',breve:'Elenco',icona:'filtri',apri:v0.vai});
  }else if(r.tipo==='info'&&r.come)a.push({id:'come',testo:'Come risolvere',breve:'Come fare',icona:'aiuto',come:r.come});
  return a;
}
/**
 * Cambia le voci di una riga e aggiorna i contatori: ogni voce persa scende di 1 (ripresa, sale di 1); il gruppo scende di 1 solo se la riga non ha piu'
 * nessuna voce di quel gruppo (e risale se ne riprende una). Q = {voci, gr}.
 */
function cambiaVoci(Q,r,nuove){
  var prima=r.voci,gs={};
  prima.concat(nuove).forEach(function(id){gs[gruppoDi(id)]=1;});
  prima.forEach(function(id){if(nuove.indexOf(id)<0&&Q.voci[id])Q.voci[id].n=Math.max(0,Q.voci[id].n-1);});
  nuove.forEach(function(id){if(prima.indexOf(id)<0&&Q.voci[id])Q.voci[id].n+=1;});
  Object.keys(gs).forEach(function(k){
    var G=Q.gr[k],inG=function(id){return gruppoDi(id)===k;},aveva=prima.some(inG),ha=nuove.some(inG);
    if(!G)return;
    if(aveva&&!ha)G.n=Math.max(0,G.n-1);else if(!aveva&&ha)G.n+=1;
  });
  r.voci=nuove.slice();
}
/** Altezza di una riga della coda (px): titolo da 20 + sottoriga da 20 + 4 di respiro; passa al CSS come --rcd (.cd-r) e decide quante righe entrano. */
var RIGA_CODA=44;
/** Numero da mostrare per il filtro attivo (nessun filtro: somma dei gruppi, ognuno senza doppioni). */
function contaFiltro(Q){
  var f=S.oggi.filtro;
  if(!f)return Q.gruppi.reduce(function(s,g){return s+g.n;},0);
  if(Q.voci[f])return Q.voci[f].n;
  var g=Q.gr[f];return g?g.n:0;
}
function widgetCoda(Q,cls){
  var sel=Q.selIniziale||null,nomeFiltro=function(){var f=S.oggi.filtro;if(!f)return '';var v=Q.voci[f];return v?v.chip.charAt(0).toUpperCase()+v.chip.slice(1):(Q.gr[f]?Q.gr[f].corto:'');};
  var contaEl=E('span',{class:'cd-n num'}),chipW=E('span',{class:'cd-chip-w'});
  var lista=E('div',{class:'cd-l',role:'grid','aria-label':'Da fare adesso'});
  var vuotoEl=E('div',{class:'cd-ok',hidden:true});
  var live=E('div',{class:'sr',role:'status','aria-live':'polite'});
  var tutti=E('button',{type:'button',class:'cd-all',on:{click:function(){vaiEspanso('coda');}}});
  var piede=E('div',{class:'cd-f'},tutti);
  lista.style.setProperty('--rcd',RIGA_CODA+'px');
  var el=wg({nome:'coda',titolo:'Da fare adesso',classe:'g-cd '+cls,controlli:[chipW]});
  $('.wg-t',el).appendChild(contaEl);
  el.corpo.appendChild(lista);el.corpo.appendChild(vuotoEl);el.corpo.appendChild(piede);el.corpo.appendChild(live);

  function visibili(){return Array.prototype.filter.call(lista.children,function(r){return !r.hidden&&!r.classList.contains('esce');});}
  function rigaDi(nodo){var k=nodo&&nodo.getAttribute('data-k');return Q.righe.filter(function(r){return r.k===k;})[0]||null;}
  function rigaSel(){return sel?Q.righe.filter(function(r){return r.k===sel&&r.el&&r.voci.length>0;})[0]||null:null;}
  function annuncia(t){live.textContent='';setTimeout(function(){live.textContent=t;},40);}
  /** Un solo elemento della coda e' raggiungibile con Tab (la riga selezionata, altrimenti la prima); le altre righe si raggiungono con j e k. */
  function aggiornaTab(){
    var v=visibili(),su=v.filter(function(n){return n.getAttribute('data-k')===sel;})[0]||v[0];
    Array.prototype.forEach.call(lista.children,function(n){
      var t=n===su?'0':'-1';n.setAttribute('tabindex',t);
      $$('button',n).forEach(function(b){b.setAttribute('tabindex',t);});
    });
  }
  function seleziona(r,fuoco){
    sel=r?r.k:null;
    Q.righe.forEach(function(x){if(x.el){x.el.classList.toggle('sel',x.k===sel);x.el.setAttribute('aria-selected',x.k===sel?'true':'false');}});
    aggiornaTab();
    if(r&&fuoco&&r.el)r.el.focus({preventScroll:true});
  }
  function adatta(){
    var n=Math.max(1,Math.floor(lista.clientHeight/RIGA_CODA)),i=0;
    Array.prototype.forEach.call(lista.children,function(r){
      if(r.classList.contains('esce'))return;
      r.hidden=i>=n;i++;
      // spazio che le azioni occupano in hover/focus/selezione: il titolo si restringe, la scadenza no
      var z=r.hidden?null:$('.cd-az',r);r.style.setProperty('--az-w',(z?z.offsetWidth+6:0)+'px');
    });
    aggiornaTab();
  }
  function inFiltro(r){var f=S.oggi.filtro;return !f||r.voci.some(function(id){return id===f||gruppoDi(id)===f;});}
  function aggiornaIntestazione(){
    var n=contaFiltro(Q),f=S.oggi.filtro;
    contaEl.textContent=num(n);el.classList.toggle('filtrata',Boolean(f));
    chipW.textContent='';
    if(f){
      var t=nomeFiltro();
      chipW.appendChild(E('button',{type:'button',class:'cd-chip','aria-label':'Togli il filtro: '+t,title:(Q.voci[f]?Q.gr[gruppoDi(f)].nome+' · '+Q.voci[f].titolo:t)+'. Togli il filtro (0 o Esc)',on:{click:function(){impostaFiltro(null);}}},[E('span',{class:'cd-chip-t',text:t}),I('chiudi','s')]));
    }
    tutti.textContent='Vedi tutti ('+num(n)+')';
    piede.hidden=!(n>0);
  }
  function stato(){
    var nRighe=lista.children.length,n=contaFiltro(Q),f=S.oggi.filtro;
    lista.hidden=nRighe===0;vuotoEl.hidden=nRighe>0;
    if(nRighe>0)return;
    vuotoEl.textContent='';
    if(n>0){
      vuotoEl.appendChild(I('ok'));vuotoEl.appendChild(E('b',{text:'Le righe qui sono finite'}));
      vuotoEl.appendChild(E('span',{class:'s13',text:'Altri '+num(n)+' elementi si vedono con "Vedi tutti".'}));
    }else if(f){
      vuotoEl.appendChild(I('ok'));vuotoEl.appendChild(E('b',{text:'Tutto in ordine qui'}));
      vuotoEl.appendChild(E('button',{type:'button',class:'cd-all',text:'Togli il filtro',on:{click:function(){impostaFiltro(null);}}}));
    }else{
      vuotoEl.appendChild(I('ok'));vuotoEl.appendChild(E('b',{text:'Niente da fare adesso'}));
      vuotoEl.appendChild(E('span',{class:'s13',text:'Nessuna scadenza, ticket o documento in sospeso.'}));
    }
  }
  function sparisci(nodo,fatto){
    var fin=false;function ok(){if(fin)return;fin=true;fatto();}
    if(!nodo||RIDOTTO||!nodo.animate){ok();return;}
    nodo.classList.add('esce');
    nodo.style.setProperty('overflow','hidden');nodo.style.setProperty('pointer-events','none');
    var an=nodo.animate([{height:nodo.offsetHeight+'px',opacity:1},{height:'0px',opacity:0}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
    an.onfinish=ok;setTimeout(ok,260);
  }
  /**
   * Porta la riga allo stato st = {voci, assegnato}: contatori, riquadri e titolo si aggiornano; la riga esce (si comprime e la successiva ne prende il posto),
   * rientra o resta e si ridisegna, a seconda che abbia ancora voci e che rientri nel filtro. Mai un ricaricamento della pagina.
   */
  function applica(r,st,daTastiera){
    cambiaVoci(Q,r,st.voci);r.assegnato=st.assegnato;
    var nodo=r.el,vis=r.voci.length>0&&inFiltro(r);
    ridisegnaTessere();aggiornaIntestazione();
    if(nodo&&!vis){
      var v=visibili(),i=v.indexOf(nodo),dentro=nodo.contains(document.activeElement),eraSel=sel===r.k;
      r.el=null;
      sparisci(nodo,function(){
        if(nodo.parentNode)nodo.parentNode.removeChild(nodo);
        if(r.el)return; // nel frattempo la riga e' rientrata (Annulla o errore)
        adatta();stato();
        // da tastiera la selezione passa alla riga che ha preso il suo posto; con il mouse non resta nessuna riga selezionata
        if(dentro||eraSel){var w=visibili(),n=daTastiera?w[Math.min(i,w.length-1)]:null;seleziona(n?rigaDi(n):null,Boolean(n));}
      });
      annuncia('Elemento rimosso dalla coda');
    }else if(!nodo&&vis){
      disegna();
      if(r.el&&!RIDOTTO&&r.el.animate&&!r.el.hidden)r.el.animate([{height:'0px',opacity:0},{height:RIGA_CODA+'px',opacity:1}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)'});
    }else if(nodo&&vis){
      var nuovo=costruisciRiga(r),dentro2=nodo.contains(document.activeElement);
      nuovo.hidden=nodo.hidden;nodo.parentNode.replaceChild(nuovo,nodo);r.el=nuovo;
      adatta();
      if(dentro2){if(daTastiera)nuovo.focus({preventScroll:true});else seleziona(null,false);} // col mouse non resta nessuna riga selezionata
    }
    if(Q.cambiato)Q.cambiato(r); // il pannello di espansione (coda o ticket) si aggiorna
  }
  /**
   * Esegue un'azione che cambia dati: la riga cambia subito (esce, o resta senza quella voce), la PATCH parte in background; Annulla (6 s) rimanda il valore
   * precedente. Errore: tutto torna com'era. La riga resta "occupata" finche' la PATCH di annullo non si risolve.
   * C'e' un solo avviso con Annulla alla volta (#avviso): una seconda azione ravvicinata sostituisce il pulsante della prima, che resta eseguita.
   */
  function esegui(r,a,daTastiera){
    if(r.occupata)return;
    r.occupata=true;
    var prima={voci:r.voci.slice(),assegnato:r.assegnato},ef=a.effetto(r);
    var dopo={voci:ef.voci,assegnato:ef.assegnato!==undefined?ef.assegnato:r.assegnato};
    applica(r,dopo,daTastiera);
    var p=a.fai();
    p.then(function(){r.occupata=false;aggiornaBadge();},function(e){r.occupata=false;applica(r,prima,false);fallita(e);});
    avvisoAzione(a.msg,'Annulla',function(){
      p.then(function(){
        r.occupata=true;
        applica(r,prima,false);
        avviso('Azione annullata');
        a.annulla(prima).then(function(){r.occupata=false;aggiornaBadge();},function(e){r.occupata=false;applica(r,dopo,false);fallita(e);});
      },function(){});
    },6000);
  }
  /**
   * Azione di massa del pannello di espansione: items = [{r, a}] con a.fai. Ogni riga cambia subito come in esegui(); c'e' un solo avviso con un solo Annulla
   * per tutto il lotto (6 s). Un'azione fallita torna com'era e l'avviso dice quante sono riuscite.
   */
  function eseguiLotto(items,msg){
    var fatti=[];
    items.forEach(function(x){
      var r=x.r,a=x.a;
      if(r.occupata||!a.fai)return;
      r.occupata=true;
      var prima={voci:r.voci.slice(),assegnato:r.assegnato},ef=a.effetto(r);
      var dopo={voci:ef.voci,assegnato:ef.assegnato!==undefined?ef.assegnato:r.assegnato};
      applica(r,dopo,false);
      var it={r:r,a:a,prima:prima,dopo:dopo,fallita:false};
      it.p=a.fai().then(function(){r.occupata=false;},function(){r.occupata=false;it.fallita=true;applica(r,prima,false);});
      fatti.push(it);
    });
    if(!fatti.length)return;
    var tutte=Promise.all(fatti.map(function(it){return it.p;}));
    function annulla(){
      tutte.then(function(){
        var buoni=fatti.filter(function(it){return !it.fallita;});
        buoni.forEach(function(it){
          it.r.occupata=true;
          applica(it.r,it.prima,false);
          it.a.annulla(it.prima).then(function(){it.r.occupata=false;aggiornaBadge();},function(e){it.r.occupata=false;applica(it.r,it.dopo,false);fallita(e);});
        });
        if(buoni.length)avviso('Azioni annullate');
      });
    }
    avvisoAzione(msg,'Annulla',annulla,6000);
    tutte.then(function(){
      aggiornaBadge();
      var ko=fatti.filter(function(it){return it.fallita;}).length;
      if(ko)avvisoAzione((fatti.length-ko)+' su '+fatti.length+' completate, '+ko+' non riuscite','Annulla',annulla,6000);
    });
  }
  function lancia(r,a,daTastiera){
    if(a.fai)esegui(r,a,daTastiera);
    else if(a.apri)a.apri();
  }
  function apriCome(ancora,x){var p=popover(ancora,E('div',{class:'cd-pop'},[E('b',{text:x.come.titolo}),E('p',{text:x.come.testo})]));p.setAttribute('role','note');}
  function costruisciRiga(r){
    var az=azioniRiga(r),ck=az.filter(function(x){return x.id==='fatta';})[0];
    var s=[];
    if(r.cliente)s.push(E('span',{class:'cd-c',text:r.cliente}));
    if(r.business&&!S.business){if(s.length)s.push(E('span',{class:'sep',text:'·'}));s.push(puntoBiz(r.business));s.push(E('span',{class:'sr',text:r.business}));}
    if(r.scad){if(s.length)s.push(E('span',{class:'sep',text:'·'}));s.push(E('span',{class:'cd-d '+(r.scadTono||''),text:r.scad}));}
    var m=E(r.vai?'button':'div',{type:r.vai?'button':null,class:'cd-m',on:r.vai?{click:r.vai}:{}},[ck?null:E('span',{class:'cd-i g'+r.grav},I(r.icona,'s')),E('span',{class:'cd-t'},[E('b',{text:r.titolo}),E('span',{class:'cd-s'},s)])]);
    var kids=[];
    if(ck){
      var box=E('span',{class:'cd-bx'},I('fatto','s'));
      kids.push(E('div',{class:'cd-gc',role:'gridcell'},E('button',{type:'button',role:'checkbox','aria-checked':'false',class:'cd-ck g'+r.grav,'aria-label':ck.testo+': '+r.titolo,title:ck.testo+' (x)',on:{click:function(ev){
        ev.currentTarget.setAttribute('aria-checked','true');lancia(r,ck,ev.detail===0);
      }}},box)));
    }
    kids.push(E('div',{class:'cd-gc cd-gm',role:'gridcell'},m));
    // al piu' due pulsanti visibili: l'azione principale con un'etichetta corta e, se ce ne sono altre, il menu "..."
    var altre=az.filter(function(x){return x.id!=='fatta';}),prim=altre[0],resto=altre.slice(1),btns=[];
    if(prim)btns.push(E('button',{type:'button','data-pop':prim.come?'1':null,class:'btn sm cd-pri',title:prim.testo+(prim.tasto?' ('+prim.tasto+')':''),'aria-label':prim.testo+': '+r.titolo,on:{click:function(ev){
      if(prim.come){apriCome(ev.currentTarget,prim);return;}
      lancia(r,prim,ev.detail===0);
    }}},prim.breve));
    if(resto.length)btns.push(E('button',{type:'button','data-pop':'1',class:'btn ghost ic sm cd-mn',title:'Altre azioni','aria-label':'Altre azioni: '+r.titolo,'aria-haspopup':'menu',on:{click:function(ev){
      var tast=ev.detail===0;
      popover(ev.currentTarget,vociMenu(resto.map(function(x){return {testo:x.testo,icona:x.icona,hint:x.tasto,fn:function(){lancia(r,x,tast);}};})),{destra:true});
    }}},I('altro','s')));
    if(btns.length)kids.push(E('div',{class:'cd-az',role:'gridcell'},btns));
    return E('div',{class:'cd-r'+(sel===r.k?' sel':''),role:'row','data-k':r.k,'aria-selected':sel===r.k?'true':'false',tabindex:'-1'},kids);
  }
  function disegna(){
    lista.textContent='';
    Q.righe.forEach(function(r){
      if(!r.voci.length||!inFiltro(r)){r.el=null;return;}
      r.el=costruisciRiga(r);lista.appendChild(r.el);
    });
    aggiornaIntestazione();adatta();stato();
  }
  lista.addEventListener('focusin',function(ev){var n=ev.target.closest&&ev.target.closest('.cd-r');if(n&&!n.classList.contains('esce')){var r=rigaDi(n);if(r&&sel!==r.k)seleziona(r,false);}});
  lista.addEventListener('focusout',function(ev){if(!ev.relatedTarget||!lista.contains(ev.relatedTarget)){if(sel&&!(ev.relatedTarget===null&&!document.hasFocus()))seleziona(null,false);}});
  if(S.oggi.ascolto)document.removeEventListener('oggi:filtro',S.oggi.ascolto);
  S.oggi.ascolto=function(){sel=null;disegna();};
  document.addEventListener('oggi:filtro',S.oggi.ascolto);
  disegna();
  if(sel&&!Q.righe.some(function(r){return r.k===sel&&r.el;})){sel=null;aggiornaTab();} // la riga selezionata prima dell'aggiornamento non c'e' piu'
  Q.adatta=adatta; // dopo l'inserimento sul posto (P8) le righe che entrano si mostrano subito, prima di riportare il fuoco
  Q.leggiSel=function(){return sel;}; // l'aggiornamento automatico (P8) la riporta nella coda ricostruita
  Q.esegui=esegui;Q.lotto=eseguiLotto;Q.ridisegna=disegna; // usati dal pannello di espansione (espansi.ts)
  if(window.ResizeObserver)new ResizeObserver(adatta).observe(lista);
  /** Tasti della coda (j k a x c Invio); restituisce true se il tasto e' stato usato. */
  Q.tasto=function(ev){
    var k=ev.key,v=visibili(),t=ev.target&&ev.target.tagName;
    // con il fuoco dentro l'elenco (role=grid) anche le frecce su e giu scorrono le righe, come nei tasti j e k
    var freccia=(k==='ArrowDown'||k==='ArrowUp')&&ev.target&&lista.contains(ev.target)&&t!=='SELECT'&&t!=='INPUT'&&t!=='TEXTAREA';
    if(k==='j'||k==='k'||freccia){
      if(!v.length)return false;
      var giu=k==='j'||k==='ArrowDown';
      var i=v.findIndex(function(n){return n.getAttribute('data-k')===sel;});
      var n=i<0?0:giu?Math.min(i+1,v.length-1):Math.max(i-1,0);
      ev.preventDefault();seleziona(rigaDi(v[n]),true);return true;
    }
    var r=rigaSel();if(!r)return false;
    if(k==='Enter'){if(t==='BUTTON'||t==='A')return false;if(r.vai){ev.preventDefault();r.vai();}return true;}
    var id=k==='a'?'assegna':k==='x'?'fatta':k==='c'?'cliente':null;
    if(!id)return false;
    var a=azioniRiga(r).filter(function(x){return x.id===id;})[0];
    if(a){ev.preventDefault();lancia(r,a,true);}
    return true;
  };
  return el;
}

// ---- fatturato
/** Totali cumulati per anno (e stima cumulata dal totale dei mesi chiusi): stessa forma di f, per lineeAnni. */
function cumulaFatturato(f){
  var m=f.mese_corrente,cur=null;
  var anni=f.anni.map(function(a){var s=0,x={anno:a.anno,mesi:a.mesi.map(function(v){s+=v||0;return Math.round(s*100)/100;})};if(a.anno===f.anno)cur=x;return x;});
  var stima=null;
  if(f.stima){var run=cur&&m>=2?cur.mesi[m-2]:0;stima=f.stima.map(function(v){run+=v;return Math.round(run*100)/100;});}
  return Object.assign({},f,{anni:anni,stima:stima});
}
function widgetFatturato(f){
  var di=f.da_inizio_anno,modo=pref('oggi.fatt','mensile')==='cumulato'?'cumulato':'mensile';
  var leg=E('span',{class:'leg-w'}),segW=E('span',{class:'seg-w'}),fill=E('div',{class:'wg-fill'}),el,rid;
  function disegnaSeg(){segW.textContent='';segW.appendChild(segPicc([['mensile','Mensile'],['cumulato','Cumulato']],modo,function(v){modo=v;setPref('oggi.fatt',v);disegnaSeg();rid();},'Andamento del fatturato'));}
  disegnaSeg();
  var tot=E('span',{class:'fat-v num'});contaSu(tot,di.corrente,euro);
  var d=dlDelta(di.corrente,di.anno_precedente,'alto');
  el=wg({nome:'fatturato',titolo:'Fatturato',classe:'g-fat',controlli:[leg,segW],report:'report/fatturato',csv:function(){scarica('/export/documenti',{business:bz(),tipo:'fattura',anno:String(f.anno)});},
    corpo:[E('div',{class:'fat-k'},[tot,d,E('span',{class:'s13 mut',text:d?'vs stesso periodo '+(f.anno-1):'Nessun fatturato nello stesso periodo '+(f.anno-1)}),E('span',{class:'sp'}),E('span',{class:'s13 mut',text:'da inizio anno'})]),fill]});
  // il clic su un mese (anche con Invio) apre Fatturazione sulle fatture di quel mese; i mesi non ancora iniziati non sono cliccabili
  rid=altezzaFill(fill,function(h){return lineeAnni(modo==='cumulato'?cumulaFatturato(f):f,h,leg,{onClick:function(i){vaiFattureMese(f.anno,i+1);},cliccabile:function(i){return i<f.mese_corrente;}});},function(){wgErrore(el,function(){carica();});});
  return el;
}
/** Andamento dei ticket (solo per chi non vede gli importi): arrivati e risolti nel periodo scelto. */
function widgetAndamento(g){
  var leg=E('span',{class:'leg-w'}),fill=E('div',{class:'wg-fill'}),punti=null,el,rid;
  el=wg({nome:'andamento',titolo:'Andamento ticket',classe:'g-and',controlli:[leg],report:'report/ticket',corpo:fill});
  function disegna(h){
    if(!punti)return E('div',{class:'skel sk-b'});
    return lineChart({serie:[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1',area:true,valori:punti.map(function(p){return p.ticket_arrivati||0;})},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2',valori:punti.map(function(p){return p.ticket_risolti||0;})}],
      x:punti.map(function(p){return etichettaPeriodo(p.periodo);}),titoli:punti.map(function(p){return titoloPeriodo(p.periodo);}),fmt:num,fmtTip:num,altezza:h,idBase:'oggi-tk',titolo:'Andamento ticket',legendaIn:leg});
  }
  rid=altezzaFill(fill,disegna,function(){wgErrore(el,function(){carica();});});
  api('/kpi/serie',{business:bz(),da:giorniFa(Number(g)),a:giorniFa(0),granularita:Number(g)>45?'settimana':'giorno'}).then(function(r){punti=r.serie||[];rid();}).catch(function(){wgErrore(el,function(){carica();});});
  return el;
}

// ---- riga C: ticket, ticket per stato, clienti e attività
function miniKpi(etichetta,valore,delta,senzaDati){return E('div',{class:'mk'},[E('div',{class:'mk-l',text:etichetta}),E('b',{class:'mk-v num',text:senzaDati?'—':valore,title:senzaDati?senzaDati:null}),E('div',{class:'mk-d'},delta)]);}
function barraSla(nome,pct){
  var i=E('i',{class:tonoPct(pct)});i.style.width=(pct==null?0:Math.max(0,Math.min(100,pct)))+'%';
  return E('div',{class:'sla-b',role:'img','aria-label':nome+': '+(pct==null?'nessun dato':pct+'%')},[E('div',{class:'sla-r'},[E('span',{text:nome}),E('b',{class:'num',text:pct==null?'-':pct+'%'})]),E('div',{class:'sla-t'},i)]);
}
function widgetTicket(t){
  var g=t.giorni,senza=t.sla_risposta_pct==null&&t.sla_risoluzione_pct==null;
  return wg({nome:'ticket',titolo:'Ticket',sotto:'ultimi '+g+' giorni',classe:'g-r',report:'report/ticket',corpo:[
    E('div',{class:'mk-g'},[
      miniKpi('Aperti ora',num(t.aperti),null),
      miniKpi('Risolti',num(t.risolti_30g),dlDelta(t.risolti_30g,t.risolti_30g_precedenti,'alto')),
      miniKpi('1ª risposta',ore(t.prima_risposta_mediana_ore),dlDelta(t.prima_risposta_mediana_ore,t.prima_risposta_mediana_ore_precedente,'basso'),t.prima_risposta_mediana_ore==null?'Nessuna risposta nel periodo':null)
    ]),
    E('div',{class:'sla-s'},senza?E('div',{class:'mut',text:'Nessun ticket con SLA nel periodo'}):E('div',{class:'sla-g'},[barraSla('SLA risposta',t.sla_risposta_pct),barraSla('SLA risoluzione',t.sla_risoluzione_pct)]))
  ]});
}
function widgetStati(t){
  var el=wg({nome:'stati',titolo:'Ticket per stato',sotto:'aperti · risolti',classe:'g-r',report:'report/ticket'});
  // il periodo non entra nel sottotitolo a 1280 px: sta nel suggerimento al passaggio del mouse
  var sotto=$('.wg-s',el);if(sotto)sotto.setAttribute('title','Aperti ora; risolti e chiusi degli ultimi '+t.giorni+' giorni');
  // il numero di risolti e chiusi conta solo gli ultimi N giorni, l'elenco di arrivo li mostra tutti
  function nota(r){return r.voce==='risolto'||r.voce==='chiuso'?'Il numero conta gli ultimi '+t.giorni+' giorni, l’elenco mostra tutti i risolti e chiusi':null;}
  function riempi(){
    el.corpo.textContent='';
    try{el.corpo.appendChild(donut({voci:t.per_stato,centro:'ticket',mappa:ST,nota:nota,onClick:function(r){vaiTicketStato(r.voce);}}));}catch(e){wgErrore(el,riempi);}
  }
  riempi();
  return el;
}
/** Ripartizione per attività (solo nella vista Tutti): barra proporzionale e tabella; un clic sulla riga apre quell'attività. Al massimo 5 righe. */
function tabellaAttivita(righe,soldi,anno){
  var chiave=soldi?'fatturato_anno':'ticket_aperti';
  var ord=righe.slice().sort(function(a,b){return (b[chiave]||0)-(a[chiave]||0)||String(a.business).localeCompare(String(b.business));}).slice(0,5);
  var barra=E('div',{class:'rip',role:'img','aria-label':soldi?'Fatturato per attività':'Ticket aperti per attività'});
  righe.forEach(function(r){
    if(!(r[chiave]>0))return;
    var i=E('i',{class:'bz c'+hashN(r.business),title:r.business+': '+(soldi?euro(r[chiave]):num(r[chiave]))});
    var cb=coloreBiz(r.business);if(cb)i.style.background=cb;
    i.style.flexGrow=r[chiave];i.style.flexBasis='0';barra.appendChild(i);
  });
  var th=[E('th',{scope:'col',text:'Attività'})].concat(soldi?[E('th',{scope:'col',class:'n',text:String(anno)})]:[]).concat([E('th',{scope:'col',class:'n',text:'Ticket'})]);
  var corpo=ord.map(function(r){
    return E('tr',{class:'cl',on:{click:function(){impostaBusiness(r.business);}}},[E('td',{class:'nb'},E('button',{type:'button',class:'rl rl-in',title:'Mostra solo '+r.business,on:{click:function(ev){ev.stopPropagation();impostaBusiness(r.business);}}},[puntoBiz(r.business),E('b',{class:'nm',text:r.business})]))].concat(soldi?[E('td',{class:'n num',text:euro(r.fatturato_anno)})]:[]).concat([E('td',{class:'n num',text:num(r.ticket_aperti)})]));
  });
  return E('div',null,[barra,E('table',{class:'tbl cmp'},[E('caption',{class:'sr',text:'Clienti per attività'}),E('thead',null,E('tr',null,th)),E('tbody',null,corpo)])]);
}
function widgetClienti(r,f){
  var cl=r.clienti,multi=Boolean(r.per_attivita&&r.per_attivita.length>1),segW=E('span',{class:'seg-w'});
  var el=wg({nome:'clienti',titolo:'Clienti',titoloNascosto:multi,classe:'g-r',report:'report/clienti',controlli:multi?[segW]:null});
  function riga(etichetta,valore,delta,vai0){return E('button',{type:'button',class:'cl-r',on:{click:vai0}},[E('span',{text:etichetta}),delta,E('b',{class:'num',text:valore})]);}
  function riempi(){
    el.corpo.textContent='';
    if(multi){segW.textContent='';segW.appendChild(segPicc([['clienti','Clienti'],['attivita','Per attività']],S.oggi.cl,function(v){S.oggi.cl=v;riempi();},'Clienti o ripartizione per attività'));}
    if(multi&&S.oggi.cl==='attivita'){el.corpo.appendChild(tabellaAttivita(r.per_attivita,Boolean(f),f?f.anno:null));return;}
    var apri=function(){vai('crm/clienti');};
    el.corpo.appendChild(E('div',{class:'cl-k'},[E('div',{class:'mut',text:'In anagrafica'}),E('div',{class:'cl-big num',text:num(cl.totali)})]));
    el.corpo.appendChild(riga('Nuovi, '+cl.giorni+' g',num(cl.nuovi_30g),dlDelta(cl.nuovi_30g,cl.nuovi_30g_precedenti,'alto'),apri));
    el.corpo.appendChild(riga('Con ticket aperti',num(cl.con_ticket_aperti),null,apri));
    if(cl.attivi_12m!=null)el.corpo.appendChild(riga('Attivi 12 mesi',num(cl.attivi_12m),null,apri));
  }
  riempi();
  return el;
}

// ---- aggiornamento automatico (P8, #51 #52 #53): la home si ricarica da sola ogni 60 s con la scheda visibile, senza ridisegnare se i dati non cambiano
/** Attesa (ms) prima del prossimo ricaricamento: 60 s; dopo il 1° errore di fila 60 s, dopo il 2° 120 s, dal 3° in poi 300 s. */
function attesaPoll(errori){var a=[60000,60000,120000,300000];return a[Math.min(Math.max(errori|0,0),3)];}
/** Dati vecchi: ultimo ricaricamento riuscito oltre 5 minuti fa (o mai). ok e adesso in ms. */
function datiVecchi(ok,adesso){return ok==null||adesso-ok>300000;}
/** Al ritorno sulla scheda si ricarica subito se sono passati piu' di 60 s dall'ultimo ricaricamento riuscito. */
function daRicaricare(ok,adesso){return ok==null||adesso-ok>60000;}
/** Confronto in profondita' tra due valori JSON. */
function ugualiDati(a,b){
  if(a===b)return true;
  if(a==null||b==null||typeof a!=='object'||typeof b!=='object')return false;
  if(Array.isArray(a)!==Array.isArray(b))return false;
  var ka=Object.keys(a),kb=Object.keys(b);
  if(ka.length!==kb.length)return false;
  return ka.every(function(k){return Object.prototype.hasOwnProperty.call(b,k)&&ugualiDati(a[k],b[k]);});
}
/** Sezioni della risposta di /oggi che sono cambiate (generato_il non conta). Senza risposta precedente cambia tutto. */
function oggiCambi(vecchio,nuovo){
  return ['da_risolvere','fatturato','ticket','clienti','per_attivita'].filter(function(k){return !vecchio||!ugualiDati(vecchio[k],nuovo[k]);});
}
/** Pezzi della pagina da ricostruire per le sezioni cambiate; sx = senza importi (al posto del fatturato c'e' l'andamento dei ticket). */
function oggiSlot(cambi,sx){
  var q={tessere:false,fat:false,coda:false,ticket:false,stati:false,clienti:false};
  function ha(n){return cambi.indexOf(n)>=0;}
  if(ha('da_risolvere')){q.tessere=true;q.coda=true;}
  if(ha('fatturato')){q.fat=true;q.clienti=true;}
  if(ha('ticket')){q.ticket=true;q.stati=true;if(sx)q.fat=true;}
  if(ha('clienti')||ha('per_attivita'))q.clienti=true;
  return q;
}
/** La struttura della pagina cambia (arrivano o spariscono gli importi): si ricostruiscono tutti i pezzi. */
function oggiStruttura(a,b){
  return Boolean(a.fatturato)!==Boolean(b.fatturato)||Boolean(a.da_risolvere&&a.da_risolvere.fatturazione)!==Boolean(b.da_risolvere&&b.da_risolvere.fatturazione);
}
/** Stato dell'indicatore: scaduta (401), offline, rete (ultimo ricaricamento fallito), vecchi (oltre 5 minuti), ok. */
function statoAgg(o){
  if(o.scaduta)return 'scaduta';
  if(o.offline)return 'offline';
  if(o.errore)return 'rete';
  return datiVecchi(o.ok,o.adesso)?'vecchi':'ok';
}
/** Il ricaricamento automatico parte solo con scheda visibile e senza pannello di espansione, finestra, palette, pannello laterale o azione in corso (da annullare). */
function pollConsentito(c){
  return Boolean(c.visibile)&&!c.pannello&&!c.modale&&!c.palette&&!c.dettaglio&&!c.occupato;
}
/** Una risposta di /oggi e' valida solo con le sezioni che la pagina legge: un 200 con corpo vuoto o troncato (che chiama() legge come {}) e' un errore. */
function rispostaOggiValida(r){
  return Boolean(r&&typeof r==='object'&&r.da_risolvere&&typeof r.da_risolvere==='object'&&r.ticket&&typeof r.ticket==='object'&&r.clienti&&typeof r.clienti==='object'&&r.generato_il);
}
/** Etichette relative ("scade tra 3 h", "emessa 71 g fa") non si ricalcolano se i dati sono uguali: la coda si ricostruisce comunque dopo 5 minuti (ts = ultima ricostruzione, in ms). */
function daRicostruire(ts,adesso){return ts==null||adesso-ts>300000;}
/** Perche' il ricaricamento e' in pausa (testo per l'utente), oppure null. Con la sola finestra "Annulla" aperta (occupato senza inCorso) nessun messaggio: un avviso cancellerebbe il toast e il tasto z. */
function motivoPausa(c){
  if(c.pannello)return 'In pausa: chiudi il pannello e riprova';
  if(c.modale||c.palette||c.dettaglio)return 'In pausa: chiudi la finestra e riprova';
  if(c.inCorso)return 'Un’azione è in corso: riprova tra un momento';
  return null;
}
/** Nome leggibile di una sincronizzazione (oggi non ce ne sono: nessuna copia di clienti e ticket nel DB, #59). */
function nomeSync(nome){
  var n=String(nome==null?'':nome);
  if(n==='clienti')return 'Clienti da ClickUp';
  if(n.indexOf('ticket:')===0)return 'Ticket · '+n.slice(7);
  return n;
}
var POLL={ok:null,coda:null,generato:null,errori:0,errore:null,offline:false,scaduta:false,volo:0,seq:0,manuale:false,timer:0};
function sessioneScaduta(){return POLL.scaduta;}
/** 401 visto da altre richieste (il badge): stesso invito ad accedere di nuovo, senza reindirizzare. */
function segnaScaduta(){if(POLL.scaduta)return;POLL.scaduta=true;clearTimeout(POLL.timer);oggiIndicatore();}
/** Una riga della coda ha un'azione in corso (richiesta non ancora conclusa). */
function oggiAzioneInCorso(){var Q=S.oggi.q;return Boolean(Q&&Q.righe.some(function(r){return r.occupata;}));}
/** Azione in corso oppure finestra "Annulla" aperta: in entrambi i casi la coda non si ricostruisce. */
function oggiOccupato(){return Boolean(annullaAvviso)||oggiAzioneInCorso();}
function oggiContesto(){
  var m=$('#modale'),p=$('#palette'),d=$('#dettaglio');
  return {visibile:!document.hidden,pannello:Boolean(ESP),modale:Boolean(m&&!m.hidden),palette:Boolean(p&&!p.hidden),dettaglio:Boolean(d&&!d.hidden),occupato:oggiOccupato(),inCorso:oggiAzioneInCorso()};
}
function pollAvvia(r){
  POLL.ok=Date.now();POLL.coda=Date.now();POLL.generato=r.generato_il;POLL.errori=0;POLL.errore=null;POLL.scaduta=false;POLL.volo=0;POLL.manuale=false;
  POLL.offline=typeof navigator!=='undefined'&&navigator.onLine===false;
}
function pollPianifica(ms){
  clearTimeout(POLL.timer);
  if(!S.oggiVivo||POLL.scaduta||document.hidden)return;
  POLL.timer=setTimeout(function(){oggiAggiorna(false);},ms||attesaPoll(POLL.errori));
}
/** Aggiorna l'indicatore "Aggiornato alle HH:MM" (o "Dati di HH:MM" in ambra) e il banner di errore; il banner si ricostruisce solo se cambia il tipo. */
function oggiIndicatore(){
  var a=S.oggi.agg;if(!a||!a.isConnected)return;
  var st=statoAgg({ok:POLL.ok,errore:POLL.errore,offline:POLL.offline,scaduta:POLL.scaduta,adesso:Date.now()});
  var hm=POLL.generato?orario(POLL.generato):'',occ=Boolean(POLL.volo&&POLL.manuale);
  var testo=occ?'Aggiornamento…':(st==='ok'?'Aggiornato alle ':'Dati di ')+hm;
  var cls='ag'+(st==='ok'?'':' vecchi')+(occ?' agg':''),firma=cls+'|'+testo;
  if(a.getAttribute('data-f')!==firma){ // si riscrive solo se cambia qualcosa (nessuna mutazione inutile, il fuoco non si perde)
    a.setAttribute('data-f',firma);a.className=cls;
    a.textContent='';a.appendChild(E('span',{class:'ag-a'},[E('i',{class:'ag-p'}),testo]));
    a.setAttribute('aria-label',testo+'. Stato dei dati e sincronizzazione');
  }
  var w=S.oggi.bw;if(!w)return;
  var tipo=st==='scaduta'||st==='offline'||st==='rete'?st:'';
  if(w.getAttribute('data-k')===tipo)return;
  w.setAttribute('data-k',tipo);w.textContent='';
  if(!tipo)return;
  if(tipo==='scaduta')w.appendChild(E('span',{class:'ag-ban rosso',role:'alert'},[I('allarme','s'),E('span',{class:'ag-bt',text:'Sessione scaduta. Accedi di nuovo per continuare.'}),E('button',{type:'button',class:'ag-bb',text:'Accedi',on:{click:function(){location.href='/dashboard/login';}}})]));
  else w.appendChild(E('span',{class:'ag-ban',role:'alert'},[I('allarme','s'),E('span',{class:'ag-bt',text:(tipo==='offline'?'Sei offline. ':'Aggiornamento non riuscito. ')+'Resto sugli ultimi dati.'}),E('button',{type:'button',class:'ag-bb',text:'Riprova',on:{click:function(){oggiAggiorna(true);}}})]));
}
/** Un ricaricamento di /oggi. manuale = richiesto dall'utente (Aggiorna ora, tasto r, Riprova). Mai un ridisegno se i dati sono uguali. */
function oggiAggiorna(manuale){
  clearTimeout(POLL.timer);
  if(!S.oggiVivo||POLL.volo)return;
  var c=oggiContesto();
  if(manuale)c.visibile=true;
  if(!pollConsentito(c)){
    var perche=manuale?motivoPausa(c):null;
    if(perche)avviso(perche);
    pollPianifica(10000);return;
  }
  var b=bz(),g=giorniOggi(),gen=S.oggi.gen,mio=++POLL.seq;
  POLL.volo=mio;POLL.manuale=Boolean(manuale);oggiIndicatore();
  function fine(){if(POLL.volo===mio){POLL.volo=0;POLL.manuale=false;}}
  api('/oggi',{business:b,giorni:g},{senzaLogin:true,timeoutMs:20000}).then(function(r){
    if(!rispostaOggiValida(r))throw new Error('risposta non valida'); // 200 con corpo vuoto o troncato: errore, come la rete
    fine();
    // la pagina e' cambiata mentre si aspettava (altra rotta, attivita', periodo): la risposta si scarta
    if(!S.oggiVivo||gen!==S.oggi.gen||b!==bz()||g!==giorniOggi()){if(S.oggiVivo&&gen===S.oggi.gen)pollPianifica();return;}
    if(!pollConsentito(oggiContesto())){oggiIndicatore();pollPianifica(10000);return;}
    POLL.ok=Date.now();POLL.errori=0;POLL.errore=null;POLL.scaduta=false;POLL.generato=r.generato_il;
    var cambi=oggiCambi(S.oggi.r,r),dati=cambi.length>0;
    if(daRicostruire(POLL.coda,Date.now())&&cambi.indexOf('da_risolvere')<0)cambi.push('da_risolvere'); // etichette relative ferme: si ricostruisce anche a dati uguali
    if(cambi.length){try{oggiAggiornaPezzi(r,cambi);}catch(e){carica();return;}}
    oggiIndicatore();
    if(manuale)avviso(dati?'Dati aggiornati':'Già aggiornato');
    pollPianifica();
  }).catch(function(e){
    fine();
    if(!S.oggiVivo||gen!==S.oggi.gen)return;
    if(e&&e.status===401){segnaScaduta();return;} // invito a rifare il login, niente altri tentativi
    POLL.errori++;POLL.errore=e||true;
    oggiIndicatore();pollPianifica();
  });
}
/** Dove sta il fuoco se e' dentro uno dei pezzi che si ricostruiscono: pezzo, riga della coda (per chiave) o posizione tra gli elementi focalizzabili. */
function oggiFuoco(vecchi){
  var a=document.activeElement;
  if(!a||a===document.body)return null;
  var rad=null;vecchi.forEach(function(v){if(v&&v.contains(a))rad=v;});
  if(!rad)return null;
  var sel=rad.id?'#'+rad.id:'.tl[data-g="'+rad.getAttribute('data-g')+'"]',riga=a.closest?a.closest('.cd-r'):null;
  if(riga)return {sel:sel,k:riga.getAttribute('data-k'),su:a===riga?-1:$$('button',riga).indexOf(a),i:0};
  return {sel:sel,k:null,su:0,i:$$('button,input,select,textarea,a[href],[tabindex]',rad).indexOf(a)};
}
function oggiRipristinaFuoco(f){
  if(!f)return;
  var rad=$(f.sel);if(!rad)return;
  var t=null;
  if(f.k!==null){
    var riga=$$('.cd-r',rad).filter(function(x){return x.getAttribute('data-k')===f.k;})[0];
    if(riga){var bs=$$('button',riga);t=f.su<0?riga:(bs[Math.min(f.su,bs.length-1)]||riga);}else t=rad; // la riga non c'e' piu': il fuoco resta nella coda
  }else{var fz=$$('button,input,select,textarea,a[href],[tabindex]',rad);t=fz[Math.min(Math.max(f.i,0),fz.length-1)]||rad;}
  if(t&&t.focus)t.focus({preventScroll:true});
}
var OGGI_PEZZI=['tessere','fat','coda','ticket','stati','clienti'];
var OGGI_TUTTO={tessere:true,fat:true,coda:true,ticket:true,stati:true,clienti:true};
/** Aggiorna sul posto i soli pezzi che dipendono dai dati cambiati: fuoco, selezione della coda e scorrimento restano, nessun conteggio animato, dissolvenza leggera. */
function oggiAggiornaPezzi(r,cambi){
  var grid=S.oggi.grid,el=S.oggi.el,vec=S.oggi.r,g=giorniOggi();
  if(!grid||!grid.isConnected||!el)throw new Error('pagina non montata');
  var q=oggiStruttura(vec,r)?OGGI_TUTTO:oggiSlot(cambi,!r.fatturato);
  var vecchi=[];
  OGGI_PEZZI.forEach(function(k){if(q[k])vecchi=vecchi.concat(el[k]);});
  var fuoco=oggiFuoco(vecchi),sy=window.scrollY,Qv=S.oggi.q,selPrec=q.coda&&Qv&&Qv.leggiSel?Qv.leggiSel():null;
  var lc=$('.cd-l',grid),lcs=lc?lc.scrollTop:0;
  tipNascondi();
  S.silenzio=true;var nuovi;
  try{nuovi=oggiCostruisci(r,g,q,selPrec);}finally{S.silenzio=false;}
  grid.classList.toggle('sx',!r.fatturato);
  OGGI_PEZZI.forEach(function(k){
    if(!q[k])return;
    var vv=[].concat(el[k]),nn=[].concat(nuovi[k]),rif=vv[0];
    nn.forEach(function(n){n.classList.add('sil');rif.parentNode.insertBefore(n,rif);}); // 'sil': durata zero alle animazioni CSS dei soli nodi nuovi
    vv.forEach(function(v){if(v.parentNode)v.parentNode.removeChild(v);});
    el[k]=nuovi[k];
    if(!RIDOTTO)nn.forEach(function(n){if(n.animate)n.animate([{opacity:.45},{opacity:1}],{duration:260,easing:'ease-out'});});
  });
  // dopo l'inserimento 'sil' si toglie: le animazioni sono gia' finite (durata zero) e quelle successive (pulsazione, scheletri) tornano normali
  var nuoviNodi=[];OGGI_PEZZI.forEach(function(k){if(q[k])nuoviNodi=nuoviNodi.concat(nuovi[k]);});
  setTimeout(function(){nuoviNodi.forEach(function(n){n.classList.remove('sil');});},1500);
  if(q.coda)POLL.coda=Date.now();
  if(q.coda&&S.oggi.q&&S.oggi.q.adatta)S.oggi.q.adatta();
  oggiRipristinaFuoco(fuoco);
  var lc2=$('.cd-l',grid);if(lc2&&lcs)lc2.scrollTop=lcs;
  if(window.scrollY!==sy)window.scrollTo(0,sy);
  if(q.tessere){
    var D=r.da_risolvere,tk=D.ticket_da_prendere.n,at=D.attivita.scadute,lato=$('#lato');
    if(S.badge.ticket!==tk||S.badge.attivita!==at){S.badge.ticket=tk;S.badge.attivita=at;if(!(lato&&lato.contains(document.activeElement)))menu();}
  }
}
/** Popover dell'indicatore: stato dei dati della pagina, ultime sincronizzazioni (ClickUp e ticket, con eventuali errori) e "Aggiorna ora". */
function oggiPopover(ancora,daTastiera){
  var st=statoAgg({ok:POLL.ok,errore:POLL.errore,offline:POLL.offline,scaduta:POLL.scaduta,adesso:Date.now()});
  var nota={ok:'Si aggiorna da sola ogni minuto, mentre la scheda è visibile.',vecchi:'I dati hanno più di 5 minuti: sto aspettando il prossimo aggiornamento.',rete:'Non riesco ad aggiornare: resto sugli ultimi dati ricevuti.',offline:'Sei offline: resto sugli ultimi dati ricevuti.',scaduta:'La sessione è scaduta: accedi di nuovo per continuare.'}[st];
  var elenco=E('div',{class:'ag-sy','aria-live':'polite'},E('span',{class:'s13 mut',text:'Caricamento…'}));
  var vai0=E('button',{type:'button',class:'btn sm ag-go',on:{click:function(){chiudiPop();oggiAggiorna(true);}}},[I('riapri','s'),'Aggiorna ora',E('kbd',{text:'R'})]);
  var corpo=E('div',{class:'ag-pc'},[
    E('div',{class:'h cap',text:'Dati di questa pagina'}),
    E('div',{class:'ag-r'},[E('span',{text:'Aggiornato'}),E('b',{class:'num',text:POLL.generato?orario(POLL.generato)+' · '+fa(POLL.generato):'–'})]),
    E('p',{class:'ag-n s13',text:nota}),
    E('div',{class:'h cap',text:'Sincronizzazione dei dati'}),elenco,
    E('hr'),vai0
  ]);
  var p=popover(ancora,corpo);
  p.classList.add('ag-pop');p.setAttribute('role','dialog');p.setAttribute('aria-label','Stato dei dati');
  p.rendiFuoco=function(){if(ancora.isConnected)ancora.focus({preventScroll:true});}; // alla chiusura il fuoco torna sull'indicatore
  if(daTastiera)vai0.focus();
  api('/sync/stato',null,{senzaLogin:true}).then(function(r){
    elenco.textContent='';
    var righe=r.sync||[];
    if(!righe.length){elenco.appendChild(E('span',{class:'s13 mut',text:'Nessuna sincronizzazione registrata.'}));return;}
    righe.forEach(function(x){
      elenco.appendChild(E('div',{class:'ag-r'},[E('span',{text:nomeSync(x.nome)}),E('span',{class:'ag-v',title:x.ultimo_ok?data(x.ultimo_ok):null,text:x.ultimo_ok?fa(x.ultimo_ok):'mai'})]));
      if(x.ultimo_errore)elenco.appendChild(E('div',{class:'ag-e s13'},[I('allarme','s'),'Ultimo tentativo non riuscito']));
    });
  }).catch(function(){elenco.textContent='';elenco.appendChild(E('span',{class:'s13 mut',text:'Stato della sincronizzazione non disponibile.'}));});
}
document.addEventListener('visibilitychange',function(){
  if(document.hidden){clearTimeout(POLL.timer);return;}
  if(!S.oggiVivo||POLL.scaduta)return;
  if(daRicaricare(POLL.ok,Date.now()))oggiAggiorna(false);
  else pollPianifica(Math.max(1000,attesaPoll(POLL.errori)-(Date.now()-POLL.ok)));
});
window.addEventListener('offline',function(){POLL.offline=true;if(S.oggiVivo)oggiIndicatore();});
window.addEventListener('online',function(){POLL.offline=false;if(S.oggiVivo&&!POLL.scaduta)oggiAggiorna(false);else if(S.oggiVivo)oggiIndicatore();});
setInterval(function(){if(S.oggiVivo)oggiIndicatore();},30000); // "Dati di HH:MM" compare quando passano 5 minuti anche senza nuove risposte

// ---- intestazione della pagina (40 px): titolo, data, ultimo aggiornamento (apre il popover dei dati), periodo, menu
function testataOggi(r,g){
  var agg=E('button',{type:'button','data-pop':'1',class:'ag','aria-haspopup':'dialog',on:{click:function(e){oggiPopover(e.currentTarget,e.detail===0);}}});
  var bw=E('span',{class:'ag-bw'});
  S.oggi.agg=agg;S.oggi.bw=bw;
  var mn=E('button',{type:'button','data-pop':'1',class:'btn ghost ic wg-btn','aria-label':'Altre azioni della pagina',title:'Altre azioni','aria-haspopup':'menu',on:{click:function(e){
    popover(e.currentTarget,vociMenu([{testo:'Aggiorna',icona:'riapri',hint:'R',fn:function(){oggiAggiorna(true);}},{testo:'Apri Report',icona:'report',fn:function(){vai('report');}},{sep:1},{testo:'Scorciatoie da tastiera',icona:'comando',hint:'?',fn:aiuto}]),{destra:true});
  }}},I('altro','s'));
  var h=E('header',{class:'oggi-h g-h'},[
    E('h1',{text:'Oggi'}),
    E('span',{class:'oggi-d',text:new Date().toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Rome'})}),
    E('span',{class:'sp'}),bw,agg,
    segPicc([['7','7 g'],['30','30 g'],['90','90 g']],g,function(v){setPref('oggi.giorni',v);carica();},'Periodo di confronto'),
    mn
  ]);
  oggiIndicatore();
  return h;
}
/** Segnaposto con la stessa griglia e le stesse altezze della pagina: nessun salto di layout al caricamento. */
function caricamentoOggi(){
  var v=$('#vista');v.textContent='';
  var sx=!(S.me&&S.me.soldi);
  function sk(cls){return E('div',{class:'wg sk '+cls,'aria-hidden':'true'},[E('div',{class:'skel sk-t'}),E('div',{class:'skel sk-b'})]);}
  var el=[E('div',{class:'sr',role:'status',text:'Caricamento in corso'}),E('div',{class:'oggi-h g-h','aria-hidden':'true'},E('div',{class:'skel sk-h'}))];
  for(var i=0;i<(sx?2:4);i++)el.push(sk('g-t'));
  if(sx)el.push(sk('g-and'));else el.push(sk('g-fat'));
  el.push(sk('g-cd'));
  for(var j=0;j<3;j++)el.push(sk('g-r'));
  v.appendChild(E('div',{class:'oggi-grid'+(sx?' sx':''),'aria-busy':'true'},el));
}

/** Ordine dei pezzi nella griglia, dopo l'intestazione. */
function oggiInserisci(grid,el){
  OGGI_PEZZI.forEach(function(k){[].concat(el[k]).forEach(function(n){grid.appendChild(n);});});
}
/**
 * Costruisce i pezzi di Oggi indicati da q ({tessere, fat, coda, ticket, stati, clienti}: true = da costruire) e restituisce {pezzo: nodo, tessere: [nodi]}.
 * Se q include tessere e coda ricostruisce anche Q (S.oggi.q); sel = riga della coda selezionata prima dell'aggiornamento.
 */
function oggiCostruisci(r,g,q,sel){
  var D=r.da_risolvere,f=r.fatturato,t=r.ticket,out={};
  S.oggi.r=r;
  if(q.tessere||q.coda){
    // riga A: da risolvere, al più quattro gruppi (Fatturazione e Pagamenti solo per chi vede gli importi)
    var voci=vociOggi(D);
    var Q={voci:{},gr:{},gruppi:[],righe:[]};
    voci.forEach(function(x){Q.voci[x.id]=x;});
    // il numero grande di ogni gruppo e' quello senza doppioni calcolato dall'API (D.gruppi.*.n_unici); in mancanza, la somma delle voci
    Q.gruppi=[['tk','Ticket e SLA'],['att','Attività']].concat(D.fatturazione?[['fat','Fatturazione'],['pag','Fatture da incassare']]:[]).map(function(x){
      var vv=voci.filter(function(y){return y.g===x[0];}),u=D.gruppi&&D.gruppi[GRUPPO_API[x[0]]];
      var gr={id:x[0],nome:x[1],corto:x[0]==='tk'?'Ticket':x[1],voci:vv,n:u&&u.n_unici!=null?u.n_unici:vv.reduce(function(s,y){return s+y.n;},0)};
      Q.gr[gr.id]=gr;return gr;
    });
    Q.righe=codaOggi(D);
    Q.selIniziale=sel||null;
    S.oggi.q=Q;
    // per i ticket scelti fuori dalla coda (pannello Ticket per stato): la riga della coda, esistente o creata dagli indicatori del ticket
    Q.ticketRiga=function(tk){
      var k='T'+tk.ref,e=Q.righe.filter(function(x){return x.k===k;})[0];
      if(e)return e;
      var x=rigaTicket(tk,3),v=vociTicket(tk);
      x.voci=v;x.grav=v.length?Math.min.apply(null,v.map(function(id){return GRAV[Q.voci[id].tono];})):3;
      Q.righe.push(x);return x;
    };
    if(q.tessere)out.tessere=Q.gruppi.map(function(x,i){return tessera(x,i,'g-t');});
  }
  // riga B: fatturato (o andamento dei ticket) e coda
  if(q.fat)out.fat=f?widgetFatturato(f):widgetAndamento(g);
  if(q.coda)out.coda=widgetCoda(S.oggi.q,'');
  // riga C: ticket, ticket per stato, clienti (con le attività nella vista Tutti)
  if(q.ticket)out.ticket=widgetTicket(t);
  if(q.stati)out.stati=widgetStati(t);
  if(q.clienti)out.clienti=widgetClienti(r,f);
  return out;
}

function oggi(){
  var b=bz(),g=giorniOggi();
  S.oggi.gen=(S.oggi.gen||0)+1;
  return api('/oggi',{business:b,giorni:g}).then(function(r){
    var D=r.da_risolvere,sx=!r.fatturato;
    pollAvvia(r);
    var grid=E('div',{class:'oggi-grid'+(sx?' sx':'')});
    grid.appendChild(testataOggi(r,g));
    var el=oggiCostruisci(r,g,OGGI_TUTTO,null);
    oggiInserisci(grid,el);
    S.oggi.grid=grid;S.oggi.el=el;
    var v=$('#vista');v.textContent='';v.appendChild(grid);
    oggiIndicatore();
    // tasti: 1-4 filtrano la coda sui riquadri, 0 e Esc tolgono il filtro; j k a x c Invio agiscono sulle righe della coda; r aggiorna i dati
    S.tasti=function(ev,chiuso){
      // Esc toglie il filtro solo se non c'era niente da chiudere (menu, finestra, pannello, palette): lo dice nucleo.ts nel secondo argomento
      if(ev.key==='Escape'){if(!chiuso&&S.oggi.filtro)impostaFiltro(null);return;}
      var m=$('#modale'),p=$('#palette'),d=$('#dettaglio'),popAg=popAperto&&popAperto.classList.contains('ag-pop');
      if((popAperto&&!popAg)||(m&&!m.hidden)||(p&&!p.hidden)||(d&&!d.hidden))return;
      if(ev.key==='r'||ev.key==='R'){ev.preventDefault();chiudiPop();oggiAggiorna(true);return;}
      if(popAg)return;
      if(ev.key==='0'){if(S.oggi.filtro)impostaFiltro(null);return;}
      var gruppi=S.oggi.q.gruppi,n=ev.key.length===1&&ev.key!==' '?Number(ev.key):0;
      if(n>=1&&n<=gruppi.length){impostaFiltro(gruppi[n-1].id);return;}
      if(S.oggi.q.tasto)S.oggi.q.tasto(ev);
    };
    S.badge.ticket=D.ticket_da_prendere.n;S.badge.attivita=D.attivita.scadute;menu();
    // pagina montata: da qui la barra dell'indirizzo apre e chiude solo il pannello (carica(true)); un link #/oggi/w/... aperto da zero lo apre subito
    S.oggiVivo=true;
    pollPianifica();
    var R=rotta();
    if(R.sez==='oggi'&&R.sub==='w'&&!apriEspanso(R.id,R.par))history.replaceState(null,'','#/oggi');
  });
}

// ---------------------------------------------------------------- report
function periodoRep(){return S.f.rep||(S.f.rep={giorni:'30',da:'',a:''});}
function isoGiorno(d){return d.toISOString().slice(0,10);}
function finestre(){
  var f=periodoRep(),oggi0=new Date(),n,a,da;
  if(f.giorni==='custom'&&f.da&&f.a){da=new Date(f.da);a=new Date(f.a);n=Math.max(1,Math.round((a-da)/864e5)+1);}
  else{n=Number(f.giorni);a=oggi0;da=new Date(oggi0.getTime()-n*864e5);}
  var pa=new Date(da.getTime()-864e5),pda=new Date(da.getTime()-n*864e5);
  return {cur:{da:isoGiorno(da),a:isoGiorno(a)},prec:{da:isoGiorno(pda),a:isoGiorno(pa)},n:n};
}
function granRep(n){return n>180?'mese':n>45?'settimana':'giorno';}
function report(){
  var R=rotta(),sub=R.sub||'ticket',f=periodoRep(),w=finestre(),g=granRep(w.n);
  var cur=Object.assign({business:bz(),granularita:g},w.cur),prec=Object.assign({business:bz(),granularita:g},w.prec);
  return Promise.all([api('/kpi/panoramica',cur),api('/kpi/panoramica',prec),api('/kpi/business',Object.assign({business:bz()},w.cur))]).then(function(r){
    var d=r[0],pv=r[1],bus=r[2].per_business,t=d.ticket,tp=pv.ticket,c=d.clienti,cp=pv.clienti,fa2=d.fatturato,fp=pv.fatturato;
    var seg=E('div',{class:'seg'},[['7','7 giorni'],['30','30 giorni'],['90','90 giorni'],['365','12 mesi']].map(function(x){return E('button',{type:'button',class:f.giorni===x[0]?'on':'',text:x[1],on:{click:function(){f.giorni=x[0];carica();}}});}).concat([E('button',{type:'button',class:f.giorni==='custom'?'on':'',text:'Date',on:{click:function(){
      var da=inp('r-da',f.da||w.cur.da,'date'),a=inp('r-a',f.a||w.cur.a,'date');
      modale('Periodo personalizzato',E('div',{class:'campi'},[campo('Dal',da),campo('Al',a)]),[{testo:'Annulla'},{testo:'Applica',pri:true,fn:function(){if(!val('r-da')||!val('r-a')){avviso('Indica entrambe le date',true);return;}f.giorni='custom';f.da=val('r-da');f.a=val('r-a');chiudiModale();carica();}}]);
    }}})]));
    var pg=pagina('Report',[seg],w.cur.da.split('-').reverse().join('/')+' → '+w.cur.a.split('-').reverse().join('/')+' · confronto con i '+w.n+' giorni precedenti');
    var schede=[['ticket','Ticket'],['clienti','Clienti']].concat(fa2?[['fatturato','Fatturato']]:[]);
    pg.appendChild(E('div',{class:'tabs'},schede.map(function(s){return E('button',{type:'button',class:sub===s[0]?'on':'',text:s[1],on:{click:function(){vai('report/'+s[0]);}}});})));
    var ser=function(chiave){return (d.serie||[]).map(function(x){return x[chiave]||0;});};
    var card=function(titolo,corpo,cls){return E('div',{class:'card '+(cls||'')},[E('div',{class:'h',text:titolo}),E('div',{class:'b'},corpo)]);};
    if(sub==='ticket'){
      pg.appendChild(E('div',{class:'kpis'},[
        kpiCard({titolo:'Ticket arrivati',icona:'ticket',tono:'acc',valoreNum:t.arrivati,cur:t.arrivati,prev:tp.arrivati,migliore:'basso',spark:ser('ticket_arrivati')}),
        kpiCard({titolo:'Ticket risolti',icona:'ok',tono:'grn',valoreNum:t.risolti,cur:t.risolti,prev:tp.risolti,migliore:'alto',spark:ser('ticket_risolti'),coloreSpark:'var(--grn)'}),
        kpiCard({titolo:'SLA prima risposta',icona:'orologio',valore:pc(t.sla_risposta_pct),cur:t.sla_risposta_pct,prev:tp.sla_risposta_pct,migliore:'alto',sotto:'sui ticket con SLA'}),
        kpiCard({titolo:'Prima risposta (mediana)',icona:'veloce',valore:ore(t.prima_risposta_mediana_ore),cur:t.prima_risposta_mediana_ore,prev:tp.prima_risposta_mediana_ore,migliore:'basso'}),
        kpiCard({titolo:'Tempo di risoluzione',icona:'clessidra',valore:ore(t.risoluzione_media_ore),cur:t.risoluzione_media_ore,prev:tp.risoluzione_media_ore,migliore:'basso',sotto:'media'})
      ]));
      pg.appendChild(E('div',{class:'grid g-oggi'},[card('Arrivati e risolti',lineePunti(d.serie||[],[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1'},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2'}],num,'rep-ticket','Ticket arrivati e risolti')),card('Aperti ora, per stato',donut({voci:d.distribuzioni.per_stato,centro:'aperti',mappa:ST,onClick:function(r){vaiTicketStato(r.voce);}}))]));
      pg.appendChild(E('div',{class:'grid g3'},[card('Per priorità',barreOr(d.distribuzioni.per_priorita,PR)),card('Per assegnatario',barreOr(d.distribuzioni.per_assegnato)),card('Per fonte',barreOr(d.distribuzioni.per_fonte)),card('Per categoria',barreOr(d.distribuzioni.per_categoria))]));
    }else if(sub==='clienti'){
      pg.appendChild(E('div',{class:'kpis'},[
        kpiCard({titolo:'Clienti',icona:'crm',tono:'acc',valoreNum:c.totali,sotto:'in anagrafica'}),
        kpiCard({titolo:'Nuovi clienti',icona:'su',tono:'grn',valoreNum:c.nuovi,cur:c.nuovi,prev:cp.nuovi,migliore:'alto',spark:ser('nuovi_clienti'),coloreSpark:'var(--grn)'}),
        c.attivi_12m!=null?kpiCard({titolo:'Attivi negli ultimi 12 mesi',icona:'ok',valoreNum:c.attivi_12m,sotto:'con almeno una fattura'}):null,
        kpiCard({titolo:'Su più attività',icona:'livelli',valoreNum:c.multi_business}),
        kpiCard({titolo:'Con ticket aperti',icona:'ticket',valoreNum:c.con_ticket_aperti})
      ]));
      var th=['Attività','Clienti','Ticket aperti','SLA scaduti','Arrivati','Risolti','Prima risposta'].concat(S.me.soldi?['Fatture','Fatturato']:[]);
      pg.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h',text:'Confronto tra attività'}),E('div',{class:'b scroll'},bus.length?E('table',{class:'tbl'},[
        E('caption',{class:'sr',text:'Confronto tra attività'}),E('thead',null,E('tr',null,th.map(function(h,i){return E('th',{scope:'col',class:i?'n':'',text:h});}))),
        E('tbody',null,bus.map(function(x){return E('tr',null,[E('td',null,E('span',{class:'cm'},[av(x.business,'sq'),E('b',{text:x.business})])),E('td',{class:'n',text:num(x.clienti)}),E('td',{class:'n',text:num(x.backlog)}),E('td',{class:'n'},x.sla_scaduti?tag(String(x.sla_scaduti),'rosso'):'0'),E('td',{class:'n',text:num(x.arrivati)}),E('td',{class:'n',text:num(x.risolti)}),E('td',{class:'n',text:ore(x.prima_risposta_media_ore)})].concat(S.me.soldi?[E('td',{class:'n',text:num(x.fatture)}),E('td',{class:'n',text:euro(x.fatturato)})]:[]));}))
      ]):vuoto('Nessun dato','Compariranno quando i dati arrivano dalle integrazioni.','report'))]));
    }else if(fa2){
      pg.appendChild(E('div',{class:'kpis'},[
        kpiCard({titolo:'Fatturato',icona:'euro',tono:'grn',valore:euro(fa2.fatturato),cur:fa2.fatturato,prev:fp&&fp.fatturato,migliore:'alto',spark:ser('fatturato'),coloreSpark:'var(--grn)',sotto:'prima del bollo'}),
        kpiCard({titolo:'Fatture emesse',icona:'fatture',valoreNum:fa2.fatture,cur:fa2.fatture,prev:fp&&fp.fatture,migliore:'alto'}),
        kpiCard({titolo:'Media per fattura',icona:'trattativa',valore:euro(fa2.media_fattura),cur:fa2.media_fattura,prev:fp&&fp.media_fattura,migliore:'alto'})
      ]));
      var perBus=bus.filter(function(x){return x.fatturato>0;}).map(function(x){return {voce:x.business,n:Math.round(x.fatturato)};});
      pg.appendChild(E('div',{class:'grid g-oggi'},[card('Fatturato nel tempo',lineePunti(d.serie||[],[{chiave:'fatturato',nome:'Fatturato',classe:'ch1'}],euro,'rep-fatt','Fatturato nel tempo')),card('Per attività',donut({voci:perBus,centro:'€'}))]));
      pg.appendChild(card('Primi clienti per fatturato',fa2.top_clienti.length?barreOr(fa2.top_clienti.map(function(x){return {voce:x.nome,n:Math.round(x.fatturato)};})):vuoto('Nessun dato','','euro')));
    }
  });
}
`;

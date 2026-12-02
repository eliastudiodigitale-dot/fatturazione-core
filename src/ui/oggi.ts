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
  function voce(g,n,tono,chip,corto,titolo,vai0){v.push({g:g,n:n||0,tono:tono,chip:chip,corto:corto,titolo:titolo,vai:vai0});}
  var apriMie=function(){S.a={stato:'aperte',solo_mie:true};vai('crm/dafare');};
  voce('tk',D.sla_scaduti.n,'red','SLA scaduti','scaduti','Ticket con SLA scaduto',function(){S.t.vista='sla_scaduti';vai('ticket');});
  voce('tk',D.sla_a_rischio.n,'amb','SLA a rischio','a rischio','Ticket con SLA a rischio (entro 4 ore)',function(){S.t.vista='sla_rischio';vai('ticket');});
  voce('tk',D.ticket_da_prendere.n,'blu','da prendere','da prendere','Ticket aperti e senza assegnatario',function(){S.t.vista='da_prendere';vai('ticket');});
  voce('att',D.attivita.scadute,'red','scadute','scadute','Mie attività scadute',apriMie);
  voce('att',D.attivita.n-D.attivita.scadute,'amb','di oggi','di oggi','Mie attività di oggi',apriMie);
  voce('att',D.trattative_ferme.n,'amb','trattative ferme','ferme','Trattative senza novità da più di '+D.trattative_ferme.giorni+' giorni',function(){vai('crm/trattative');});
  if(F){
    var rv=F.riservati_vecchi,df=F.da_fatturare,nt=F.pagamento_non_tracciato;
    voce('fat',rv.n,'red','bloccati','bloccati','Documenti riservati da oltre '+rv.ore+' ore e mai creati',function(){vaiFatture({stato:'riservato',ordine:'vecchi'});});
    voce('fat',F.buchi_numerazione?F.buchi_numerazione.n:0,'red','numeri mancanti','mancanti','Numeri saltati dal servizio');
    voce('fat',F.eventi_non_elaborati?F.eventi_non_elaborati.n:0,'amb','eventi in sospeso','in sospeso','Eventi non elaborati, fermi da oltre '+(F.eventi_non_elaborati?F.eventi_non_elaborati.ore:1)+' ora');
    voce('fat',df.n,'amb','da fatturare','da fatturare','Proforme senza fattura da oltre '+df.giorni+' giorni',function(){vaiFatture({tipo:'proforma',stato:'creato,inviato_sdi,consegnato',da:giorniFa(365),a:giorniFa(df.giorni),ordine:'vecchi'});});
    voce('pag',nt.n,'amb','da verificare','da verificare','Pagamento non tracciato: fatture degli ultimi '+nt.giorni+' giorni',function(){vaiFatture({tipo:'fattura',fonte:nt.fonti.join(','),da:giorniFa(nt.giorni),ordine:'recenti'});});
  }
  return v;
}

// ---- riquadri "Da risolvere" (riga A)
function impostaFiltro(id){
  S.oggi.filtro=S.oggi.filtro===id?null:id;
  $$('.tl').forEach(function(el){
    var su=el.getAttribute('data-g')===S.oggi.filtro;
    el.classList.toggle('on',su);$('.tl-b',el).setAttribute('aria-pressed',su?'true':'false');
  });
  document.dispatchEvent(new CustomEvent('oggi:filtro',{detail:{filtro:S.oggi.filtro}}));
}
function tipTessera(el,nome,voci){
  function mostra(cx,cy){tipMostra({titolo:nome,righe:voci.map(function(x){return {classe:x.n>0?(x.tono==='blu'?'acc':x.tono):'gry',nome:x.titolo,valore:num(x.n)};})},cx,cy);}
  el.addEventListener('pointerenter',function(ev){mostra(ev.clientX,ev.clientY);});
  el.addEventListener('pointermove',function(ev){mostra(ev.clientX,ev.clientY);});
  el.addEventListener('pointerleave',tipNascondi);
  el.addEventListener('focusin',function(){var r=el.getBoundingClientRect();mostra(r.left+48,r.bottom+40);});
  el.addEventListener('focusout',tipNascondi);
}
function tessera(g,i,cls){
  var voci=g.voci.slice().sort(function(a,b){return GRAV[a.tono]-GRAV[b.tono]||b.n-a.n;});
  var attive=voci.filter(function(x){return x.n>0;});
  var tot=attive.reduce(function(s,x){return s+x.n;},0),peggiore=attive[0]||null;
  var tono=peggiore&&peggiore.tono!=='blu'?peggiore.tono:'';
  var vaiG=function(){var x=attive.concat(voci).filter(function(y){return y.vai;})[0];if(x)x.vai();};
  var su=S.oggi.filtro===g.id;
  var el=E('div',{class:'tl '+cls+(su?' on':''),'data-g':g.id});
  var numEl=E('span',{class:'tl-v num '+tono});contaSu(numEl,tot);
  // il delta accanto al numero e' la voce peggiore; l'elenco sotto parte dalla seconda (niente ripetizioni), al massimo 2 voci piu' "+n"
  var resto=attive.slice(1),extra=resto.length-2;
  var micro=tot?E('span',{class:'tl-mv'},resto.slice(0,2).map(function(x,i){return E('span',null,[E('b',{text:num(x.n)}),' '+x.chip,extra>0&&i===1?E('span',{class:'tl-plus',text:' +'+extra}):null]);})):E('span',{class:'tl-ok'},[I('ok','s'),'Tutto in ordine']);
  var b=E('button',{type:'button',class:'tl-b','aria-pressed':su?'true':'false','aria-label':g.nome+': '+(tot?tot+' da risolvere. Filtra la coda (tasto '+(i+1)+')':'tutto in ordine'),title:'Doppio clic per aprire',on:{click:function(){impostaFiltro(g.id);},dblclick:vaiG}},[
    E('span',{class:'tl-c'},[E('span',{class:'cap',text:g.nome}),E('kbd',{text:String(i+1)})]),
    E('span',{class:'tl-n'},[numEl,tot&&peggiore?E('span',{class:'tl-d '+tono,text:peggiore.n+' '+peggiore.corto}):null]),
    micro
  ]);
  el.appendChild(b);
  el.appendChild(E('button',{type:'button',class:'btn ghost ic wg-btn tl-go','aria-label':'Apri '+g.nome,title:'Apri',on:{click:vaiG}},I('apri','s')));
  tipTessera(el,g.nome,voci);
  return el;
}

// ---- coda "Da fare adesso" (riga B): elenco unito delle righe già restituite da /oggi, per gravità e poi per scadenza
function codaOggi(D){
  var righe=[],visti={},tot=0,F=D.fatturazione;
  function lista(l,mappa){
    if(!l)return;
    tot+=l.n||0;
    (l.righe||[]).forEach(function(x){
      var r=mappa(x);
      if(visti[r.k]!==undefined){if(r.grav<righe[visti[r.k]].grav)righe[visti[r.k]]=r;return;}
      visti[r.k]=righe.length;righe.push(r);
    });
  }
  function tk(grav){return function(t){
    var s=statoSla(t),nx=t.prima_risposta_il?t.scade_risoluzione:t.scade_prima_risposta;
    return {k:'T'+t.ref,grav:grav,quando:nx?new Date(nx).getTime():null,icona:'ticket',titolo:t.oggetto,cliente:t.cliente_nome||t.cliente_email||'',scad:s?s.corto:'da assegnare',scadTono:s?s.tono:'',business:t.business,vai:function(){S.t.vista='tutti';vai('ticket/'+enc(t.ref));}};
  };}
  function doc(grav,icona,quale){return function(d){
    return {k:'D'+d.ref,grav:grav,quando:new Date(d.data_riserva).getTime(),icona:icona,titolo:(d.tipo==='fattura'?'Fattura ':'Proforma ')+d.numero+'/'+d.anno,cliente:d.cliente_nome||'',scad:quale(d),scadTono:'',business:d.business,vai:function(){vai('fatture/'+enc(d.ref));}};
  };}
  lista(D.sla_scaduti,tk(0));
  lista(D.sla_a_rischio,tk(1));
  lista(D.ticket_da_prendere,tk(2));
  lista(D.attivita,function(x){
    return {k:'A'+x.id,grav:x.scaduta?0:1,quando:x.scadenza?new Date(x.scadenza).getTime():null,icona:'attivita',titolo:x.titolo,cliente:x.cliente_nome||'',scad:x.scadenza?(x.scaduta?'scaduta ':'scade ')+fa(x.scadenza):'',scadTono:x.scaduta?'rosso':'',business:x.business,vai:function(){if(x.cliente_task_id)vai('crm/clienti/'+enc(x.cliente_task_id));else vai('crm/dafare');}};
  });
  lista(D.trattative_ferme,function(o){
    return {k:'O'+o.id,grav:1,quando:null,icona:'trattativa',titolo:o.titolo,cliente:o.cliente_nome||o.prospect||'',scad:(FASI[o.fase]||'')+' · ferma',scadTono:'',business:o.business,vai:function(){vai('crm/trattative');}};
  });
  if(F){
    lista(F.riservati_vecchi,doc(0,'documento',function(d){return 'riservato '+fa(d.data_riserva);}));
    lista(F.buchi_numerazione,function(x){return {k:'B'+x.tipo+x.anno+'-'+x.numero,grav:0,quando:null,icona:'attenzione',titolo:(x.tipo==='fattura'?'Fattura ':'Proforma ')+x.anno+', numero '+x.numero+' mancante',cliente:'',scad:'numerazione',scadTono:'rosso',business:'',vai:function(){vaiFatture({tipo:x.tipo,anno:String(x.anno)});}};});
    lista(F.eventi_non_elaborati,function(x){return {k:'E'+x.fonte+x.evento_id,grav:1,quando:new Date(x.ricevuto_il).getTime(),icona:'attenzione',titolo:'Evento '+x.fonte+' non elaborato',cliente:'',scad:'ricevuto '+fa(x.ricevuto_il),scadTono:'',business:'',vai:null};});
    lista(F.da_fatturare,doc(1,'documento',function(d){return 'emessa '+fa(d.data_riserva);}));
    lista(F.pagamento_non_tracciato,doc(1,'euro',function(d){return d.fonte+' · '+giorno(d.data_riserva);}));
  }
  righe.sort(function(a,b){return a.grav-b.grav||(a.quando==null)-(b.quando==null)||(a.quando||0)-(b.quando||0);});
  return {righe:righe,tot:tot};
}
function rigaCoda(r){
  var s=[];
  if(r.cliente)s.push(E('span',{class:'cd-c',text:r.cliente}));
  if(r.business&&!S.business){if(s.length)s.push(E('span',{class:'sep',text:'·'}));s.push(puntoBiz(r.business));s.push(E('span',{class:'sr',text:r.business}));}
  if(r.scad){if(s.length)s.push(E('span',{class:'sep',text:'·'}));s.push(E('span',{class:'cd-d '+(r.scadTono||''),text:r.scad}));}
  var m=E(r.vai?'button':'div',{type:r.vai?'button':null,class:'cd-m',on:r.vai?{click:r.vai}:{}},[E('span',{class:'cd-i g'+r.grav},I(r.icona,'s')),E('span',{class:'cd-t'},[E('b',{text:r.titolo}),E('span',{class:'cd-s'},s)])]);
  // .cd-az: slot per le azioni in linea della riga (completa, assegna, rispondi), le riempie il pezzo P5
  return E('div',{class:'cd-r',role:'listitem'},[m,E('span',{class:'cd-az'})]);
}
/** Altezza di una riga della coda (px): titolo da 20 + sottoriga da 20 + 4 di respiro; passa al CSS come --rcd (.cd-r) e decide quante righe entrano. */
var RIGA_CODA=44;
function widgetCoda(D,cls){
  var c=codaOggi(D);
  var lista=E('div',{class:'cd-l',role:'list','aria-label':'Da fare adesso'},c.righe.slice(0,6).map(rigaCoda));
  lista.style.setProperty('--rcd',RIGA_CODA+'px');
  var el=wg({nome:'coda',titolo:'Da fare adesso',classe:'g-cd '+cls});
  if(!c.righe.length){el.corpo.appendChild(E('div',{class:'cd-ok'},[I('ok'),E('b',{text:'Niente da fare adesso'}),E('span',{class:'s13',text:'Nessuna scadenza, ticket o documento in sospeso.'})]));return el;}
  el.corpo.appendChild(lista);
  el.corpo.appendChild(E('div',{class:'cd-f'},E('button',{type:'button',class:'cd-all',text:'Vedi tutti ('+num(c.tot)+')',on:{click:function(){vai('oggi/w/coda');}}})));
  // mostra solo le righe intere che stanno nell'altezza disponibile (le altre restano nascoste anche alla tastiera)
  function adatta(){var n=Math.max(1,Math.floor(lista.clientHeight/RIGA_CODA));Array.prototype.forEach.call(lista.children,function(r,i){r.hidden=i>=n;});}
  if(window.ResizeObserver)new ResizeObserver(adatta).observe(lista);else adatta();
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
  rid=altezzaFill(fill,function(h){return lineeAnni(modo==='cumulato'?cumulaFatturato(f):f,h,leg);},function(){wgErrore(el,function(){carica();});});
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
  var el=wg({nome:'stati',titolo:'Ticket per stato',sotto:'ultimi '+t.giorni+' giorni',classe:'g-r',report:'report/ticket'});
  function riempi(){
    el.corpo.textContent='';
    try{el.corpo.appendChild(donut({voci:t.per_stato,centro:'ticket',mappa:ST}));}catch(e){wgErrore(el,riempi);}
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
    i.style.flexGrow=r[chiave];i.style.flexBasis='0';barra.appendChild(i);
  });
  var th=[E('th',{text:'Attività'})].concat(soldi?[E('th',{class:'n',text:String(anno)})]:[]).concat([E('th',{class:'n',text:'Ticket'})]);
  var corpo=ord.map(function(r){
    return E('tr',{class:'cl',on:{click:function(){impostaBusiness(r.business);}}},[E('td',{class:'nb'},[puntoBiz(r.business),E('b',{class:'nm',text:r.business,title:r.business})])].concat(soldi?[E('td',{class:'n num',text:euro(r.fatturato_anno)})]:[]).concat([E('td',{class:'n num',text:num(r.ticket_aperti)})]));
  });
  return E('div',null,[barra,E('table',{class:'tbl cmp'},[E('thead',null,E('tr',null,th)),E('tbody',null,corpo)])]);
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

// ---- intestazione della pagina (40 px): titolo, data, ultimo aggiornamento, periodo, menu
function testataOggi(r,g){
  var hm=orario(r.generato_il);
  var agg=E('button',{type:'button',class:'ag','aria-label':'Aggiornato alle '+hm+'. Aggiorna ora',on:{click:function(){carica();}}},[E('span',{class:'ag-a'},[E('i',{class:'ag-p'}),'Aggiornato alle '+hm]),E('span',{class:'ag-b',text:'Aggiorna'})]);
  var mn=E('button',{type:'button','data-pop':'1',class:'btn ghost ic wg-btn','aria-label':'Altre azioni della pagina',title:'Altre azioni','aria-haspopup':'menu',on:{click:function(e){
    popover(e.currentTarget,vociMenu([{testo:'Aggiorna',icona:'riapri',fn:carica},{testo:'Apri Report',icona:'report',fn:function(){vai('report');}},{sep:1},{testo:'Scorciatoie da tastiera',icona:'comando',hint:'?',fn:aiuto}]),{destra:true});
  }}},I('altro','s'));
  return E('header',{class:'oggi-h g-h'},[
    E('h1',{text:'Oggi'}),
    E('span',{class:'oggi-d',text:new Date().toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Rome'})}),
    E('span',{class:'sp'}),agg,
    segPicc([['7','7 g'],['30','30 g'],['90','90 g']],g,function(v){setPref('oggi.giorni',v);carica();},'Periodo di confronto'),
    mn
  ]);
}
/** Segnaposto con la stessa griglia e le stesse altezze della pagina: nessun salto di layout al caricamento. */
function caricamentoOggi(){
  var v=$('#vista');v.textContent='';
  var sx=!(S.me&&S.me.soldi);
  function sk(cls){return E('div',{class:'wg sk '+cls,'aria-hidden':'true'},[E('div',{class:'skel sk-t'}),E('div',{class:'skel sk-b'})]);}
  var el=[E('div',{class:'oggi-h g-h','aria-hidden':'true'},E('div',{class:'skel sk-h'}))];
  for(var i=0;i<(sx?2:4);i++)el.push(sk('g-t'));
  if(sx)el.push(sk('g-and'));else el.push(sk('g-fat'));
  el.push(sk('g-cd'));
  for(var j=0;j<3;j++)el.push(sk('g-r'));
  v.appendChild(E('div',{class:'oggi-grid'+(sx?' sx':''),'aria-busy':'true'},el));
}

function oggi(){
  var b=bz(),g=giorniOggi();
  return api('/oggi',{business:b,giorni:g}).then(function(r){
    var D=r.da_risolvere,f=r.fatturato,t=r.ticket,sx=!f;
    var grid=E('div',{class:'oggi-grid'+(sx?' sx':'')});
    grid.appendChild(testataOggi(r,g));

    // riga A: da risolvere, al più quattro gruppi (Fatturazione e Pagamenti solo per chi vede gli importi)
    var voci=vociOggi(D);
    var gruppi=[['tk','Ticket e SLA'],['att','Attività']].concat(D.fatturazione?[['fat','Fatturazione'],['pag','Pagamenti']]:[]).map(function(x){
      return {id:x[0],nome:x[1],voci:voci.filter(function(y){return y.g===x[0];})};
    });
    gruppi.forEach(function(x,i){grid.appendChild(tessera(x,i,'g-t'));});

    // riga B: fatturato (o andamento dei ticket) e coda
    grid.appendChild(f?widgetFatturato(f):widgetAndamento(g));
    grid.appendChild(widgetCoda(D,''));

    // riga C: ticket, ticket per stato, clienti (con le attività nella vista Tutti)
    grid.appendChild(widgetTicket(t));
    grid.appendChild(widgetStati(t));
    grid.appendChild(widgetClienti(r,f));

    var v=$('#vista');v.textContent='';v.appendChild(grid);
    // tasti 1-4: filtro sui riquadri (la coda filtrata arriva con il pezzo successivo: oggi si aggiorna S.oggi.filtro e si emette l'evento oggi:filtro)
    S.tasti=function(ev,chiuso){
      // Esc toglie il filtro solo se non c'era niente da chiudere (menu, finestra, pannello, palette): lo dice nucleo.ts nel secondo argomento
      if(ev.key==='Escape'){if(!chiuso&&S.oggi.filtro)impostaFiltro(S.oggi.filtro);return;}
      var m=$('#modale'),p=$('#palette'),d=$('#dettaglio');if(popAperto||(m&&!m.hidden)||(p&&!p.hidden)||(d&&!d.hidden))return;
      var n=ev.key.length===1?Number(ev.key):0;
      if(n>=1&&n<=gruppi.length)impostaFiltro(gruppi[n-1].id);
    };
    S.badge.ticket=D.ticket_da_prendere.n;S.badge.attivita=D.attivita.scadute;menu();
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
      pg.appendChild(E('div',{class:'grid g-oggi'},[card('Arrivati e risolti',lineePunti(d.serie||[],[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1'},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2'}],num,'rep-ticket','Ticket arrivati e risolti')),card('Aperti ora, per stato',donut({voci:d.distribuzioni.per_stato,centro:'aperti',mappa:ST}))]));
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
        E('thead',null,E('tr',null,th.map(function(h,i){return E('th',{class:i?'n':'',text:h});}))),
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

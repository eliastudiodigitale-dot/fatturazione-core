// Pagina "Oggi" (cruscotto unico, #51: da risolvere con un clic, poi fatturato, clienti e ticket in lettura) e "Report" (analisi di dettaglio con confronto sul periodo precedente).
// I grafici (linee, ciambella, minigrafico, anello) stanno in grafici.ts. Niente dati di esempio: tutto arriva dall'API.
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
/** Riga secondaria di un elenco: parti di testo separate da "·"; nella vista Tutti l'attività ha il suo pallino. */
function sottoRiga(parti,business){
  var nodi=[];
  parti.forEach(function(p){if(p){if(nodi.length)nodi.push(' · ');nodi.push(p);}});
  if(business&&!S.business){if(nodi.length)nodi.push(' · ');nodi.push(puntoBiz(business));nodi.push(business);}
  return E('span',null,nodi);
}
function rigaTicket(t){
  var s=statoSla(t);
  return E('div',{class:'li',on:{click:function(){S.t.vista='tutti';vai('ticket/'+enc(t.ref));}}},[
    av(t.cliente_nome||t.cliente_email||t.business),
    E('div',{class:'tt'},[E('b',{text:t.oggetto}),sottoRiga([t.cliente_nome||t.cliente_email||'',t.assegnato_a?'':'da assegnare'],t.business)]),
    prio(t.priorita),s?tag(s.corto,s.tono):null
  ]);
}
function rigaAttivita(x){
  return E('div',{class:'li',on:{click:function(){if(x.cliente_task_id)vai('crm/clienti/'+enc(x.cliente_task_id));else vai('crm/dafare');}}},[
    E('input',{type:'checkbox','aria-label':'Fatta',on:{click:function(e){e.stopPropagation();},change:function(e){chiama('PATCH','/attivita/'+x.id,{completata:e.target.checked}).then(function(){avviso('Attività completata');aggiornaBadge();carica();}).catch(fallita);}}}),
    E('div',{class:'tt'},[E('b',{text:x.titolo}),sottoRiga([TIPI[x.tipo]||x.tipo,x.cliente_nome],x.business)]),
    x.scadenza?tag(data(x.scadenza),x.scaduta?'rosso':''):null
  ]);
}
function rigaTrattativa(o){
  return E('div',{class:'li',on:{click:function(){vai('crm/trattative');}}},[
    av(o.cliente_nome||o.titolo),E('div',{class:'tt'},[E('b',{text:o.titolo}),sottoRiga([o.cliente_nome,FASI[o.fase]],o.business)]),
    o.valore!=null?E('span',{class:'nb num',text:euro(o.valore)}):null
  ]);
}
function rigaDocumento(d,quando){
  return E('div',{class:'li',on:{click:function(){vai('fatture/'+enc(d.ref));}}},[
    av(d.cliente_nome||d.business),E('div',{class:'tt'},[E('b',{text:(d.tipo==='fattura'?'Fattura ':'Proforma ')+d.numero+'/'+d.anno+' · '+(d.cliente_nome||'')}),sottoRiga([quando(d)],d.business)]),
    E('span',{class:'nb num',text:euro2(Number(d.totale))})
  ]);
}
function rigaBuco(x){
  return E('div',{class:'li fermo'},[E('span',{class:'av'},I('attenzione','s')),E('div',{class:'tt'},[E('b',{text:(x.tipo==='fattura'?'Fattura ':'Proforma ')+x.anno+' · numero '+x.numero+' mancante'}),E('span',{text:'Il contatore è oltre questo numero ma il documento non esiste'})])]);
}
function rigaEvento(x){
  return E('div',{class:'li fermo'},[E('span',{class:'av'},I('attenzione','s')),E('div',{class:'tt'},[E('b',{text:'Evento '+x.fonte+' non elaborato'}),E('span',{text:x.evento_id+' · ricevuto '+fa(x.ricevuto_il)})])]);
}
function saluto(){var h=new Date().getHours();return h<6?'Buonanotte':h<13?'Buongiorno':h<18?'Buon pomeriggio':'Buonasera';}
function giorniFa(n){return new Date(Date.now()-n*864e5).toISOString().slice(0,10);}
/** Apre Fatturazione già filtrata (i filtri di Report restano). */
function vaiFatture(filtro){var rep=S.f.rep;S.f=Object.assign({anno:''},filtro);if(rep)S.f.rep=rep;vai('fatture');}
/** Differenza in percentuale rispetto a un valore precedente (null se non confrontabile). migliore = 'alto' | 'basso'. */
function dlDelta(cur,prev,migliore){
  if(cur==null||prev==null||prev===0)return null;
  var p=Math.round((cur-prev)/Math.abs(prev)*100),buono=migliore==='basso'?p<=0:p>=0;
  return E('span',{class:'dl '+(p===0?'':buono?'su':'giu')},[I(p>=0?'su':'giu-trend','s'),(p>0?'+':'')+p+'%']);
}


// ---------------------------------------------------------------- Oggi: riquadri
var CH_OGGI='oggi.espansi';
function statRiga(etichetta,valore,delta,suggerimento){return E('div',{class:'r'},[E('span',{class:'e',text:etichetta,title:suggerimento}),delta,E('span',{class:'vv',text:valore})]);}
function cardStat(titolo,sotto,righe,extra){
  return E('div',{class:'card'},[E('div',{class:'h'},[titolo,sotto?E('span',{class:'mut',text:sotto}):null]),E('div',{class:'b'},[E('div',{class:'stl'},righe),extra])]);
}
function anelloSla(titolo,pct){
  return E('div',{class:'gauge '+tonoPct(pct)},[anello(pct),E('div',{class:'cap',text:titolo,title:pct==null?'nessun ticket con SLA':'SLA rispettato'})]);
}
/** Ripartizione per attività (solo nella vista Tutti): barra proporzionale e tabella compatta; un clic sulla riga apre quell'attività. */
function ripartizione(righe,soldi,anno){
  var chiave=soldi?'fatturato_anno':'ticket_aperti';
  var barra=E('div',{class:'rip',role:'img','aria-label':soldi?'Fatturato per attività':'Ticket aperti per attività'});
  righe.forEach(function(r){
    if(!(r[chiave]>0))return;
    var i=E('i',{class:'bz c'+hashN(r.business),title:r.business+': '+(soldi?euro(r[chiave]):num(r[chiave]))});
    i.style.flexGrow=r[chiave];i.style.flexBasis='0';barra.appendChild(i);
  });
  var th=[E('th',{text:'Attività'})].concat(soldi?[E('th',{class:'n',text:String(anno)})]:[]).concat([E('th',{class:'n',text:'Ticket'})]);
  var corpo=righe.map(function(r){
    return E('tr',{class:'cl',on:{click:function(){impostaBusiness(r.business);}}},[E('td',{class:'nb'},[puntoBiz(r.business),E('b',{text:r.business})])].concat(soldi?[E('td',{class:'n num',text:euro(r.fatturato_anno)})]:[]).concat([E('td',{class:'n num',text:num(r.ticket_aperti)})]));
  });
  return E('div',{class:'card'},[E('div',{class:'h',text:'Per attività'}),E('div',{class:'b'},[barra,E('table',{class:'tbl cmp'},[E('thead',null,E('tr',null,th)),E('tbody',null,corpo)])])]);
}
/** Fatturato: totale da inizio anno e differenza nell'intestazione; compatto di default, "espandi" per altezza piena e legenda completa. */
function cardFatturato(f){
  var di=f.da_inizio_anno,box=E('div',{id:'oggi-fatt'}),legH=E('span',{class:'leg-w'});
  function riempi(si){
    box.textContent='';
    box.appendChild(lineeAnni(f,si?300:180,legH));
    if(si)box.appendChild(E('div',{class:'mut nota-f',text:(di.anno_precedente>0?'Stesso periodo '+(f.anno-1)+': '+euro(di.anno_precedente)+'. ':'Nessun fatturato nello stesso periodo '+(f.anno-1)+'. ')+'Fatture non annullate, prima del bollo. '+(f.stima?'Linea tratteggiata: stima dei mesi a venire, media mobile a 3 mesi sui mesi chiusi. Il punto vuoto è il mese in corso.':'Stima non disponibile: servono almeno 3 mesi chiusi con fatturato.')}));
  }
  riempi(eEspanso(CH_OGGI,'fatt'));
  var d=dlDelta(di.corrente,di.anno_precedente,'alto');
  return E('div',{class:'card'},[
    E('div',{class:'h fh'},['Fatturato',E('span',{class:'tot-a num',text:euro(di.corrente)}),d?E('span',{title:'rispetto allo stesso periodo del '+(f.anno-1)+': '+euro(di.anno_precedente)},d):null,E('span',{class:'mut',text:'da inizio anno'}),E('span',{class:'sp'}),legH,E('a',{href:'#',text:'Report',on:{click:function(e){e.preventDefault();vai('report/fatturato');}}}),btnEspandi(CH_OGGI,'fatt','il grafico del fatturato','oggi-fatt',riempi)]),
    E('div',{class:'b'},box)
  ]);
}

/** Pannello con le prime righe di una voce "da risolvere". */
function pannelloDr(o){
  var vt=o.vediTutti||o.vai;
  return E('div',{class:'dr-l'},[
    E('div',{class:'dr-lh'},[E('b',{text:o.pannello}),E('span',{class:'nn',text:num(o.dati.n)}),E('span',{class:'sp'}),vt?E('a',{href:'#',text:'Vedi tutti',on:{click:function(e){e.preventDefault();vt();}}}):null]),
    E('div',null,(o.righe||[]).slice(0,5).map(o.riga))
  ]);
}

function oggi(){
  var b=bz();
  return api('/oggi',{business:b}).then(function(r){
    var D=r.da_risolvere,F=D.fatturazione,f=r.fatturato,t=r.ticket,cl=r.clienti;
    var nome=(S.me.nome||'').split(' ')[0];
    var pg=pagina(saluto()+(nome?', '+nome:''));
    pg.classList.add('oggi-pg');
    $('.pg-h',pg).appendChild(E('div',{class:'sub',text:new Date().toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Rome'})}));

    // ---- 1. Da risolvere: una riga di contatori in al più quattro gruppi; "espandi" apre le prime righe del gruppo
    var G=[['tk','Ticket e SLA'],['att','Attività'],['fat','Fatturazione'],['pag','Pagamenti']].map(function(x){return {id:x[0],nome:x[1],voci:[]};});
    function voce(g,o){if(o.dati!=null&&o.dati.n>0)G.filter(function(x){return x.id===g;})[0].voci.push(o);}
    var apriMie=function(){S.a={stato:'aperte',solo_mie:true};vai('crm/dafare');};
    voce('att',{dati:D.attivita,righe:D.attivita.righe,riga:rigaAttivita,chip:'Mie attività',pannello:'Le mie attività scadute o di oggi',tono:D.attivita.scadute?'red':'amb',sotto:D.attivita.scadute+' scadute · '+(D.attivita.n-D.attivita.scadute)+' di oggi',vai:apriMie});
    voce('tk',{dati:D.ticket_da_prendere,righe:D.ticket_da_prendere.righe,riga:rigaTicket,chip:'Da prendere',pannello:'Ticket da prendere',tono:'acc',sotto:'ticket aperti e senza assegnatario',vai:function(){S.t.vista='da_prendere';vai('ticket');}});
    voce('tk',{dati:D.sla_scaduti,righe:D.sla_scaduti.righe,riga:rigaTicket,chip:'SLA scaduti',pannello:'SLA scaduti',tono:'red',sotto:'risposta o risoluzione in ritardo',vai:function(){S.t.vista='sla_scaduti';vai('ticket');}});
    voce('tk',{dati:D.sla_a_rischio,righe:D.sla_a_rischio.righe,riga:rigaTicket,chip:'SLA a rischio',pannello:'SLA a rischio',tono:'amb',sotto:'scadono entro 4 ore',vai:function(){S.t.vista='sla_rischio';vai('ticket');}});
    voce('att',{dati:D.trattative_ferme,righe:D.trattative_ferme.righe,riga:rigaTrattativa,chip:'Trattative ferme',pannello:'Trattative ferme',tono:'amb',sotto:'senza novità da più di '+D.trattative_ferme.giorni+' giorni',vai:function(){vai('crm/trattative');}});
    if(F){
      var rv=F.riservati_vecchi,df=F.da_fatturare,nt=F.pagamento_non_tracciato;
      voce('fat',{dati:rv,righe:rv.righe,riga:function(d){return rigaDocumento(d,function(x){return 'riservato '+fa(x.data_riserva);});},chip:'Bloccati',pannello:'Documenti riservati e mai creati',tono:'red',sotto:'documenti riservati da oltre '+rv.ore+' ore',vai:function(){vaiFatture({stato:'riservato',ordine:'vecchi'});}});
      voce('fat',{dati:F.buchi_numerazione,righe:F.buchi_numerazione&&F.buchi_numerazione.righe,riga:rigaBuco,chip:'Numeri mancanti',pannello:'Numeri mancanti',tono:'red',sotto:'numeri saltati dal servizio'});
      voce('fat',{dati:F.eventi_non_elaborati,righe:F.eventi_non_elaborati&&F.eventi_non_elaborati.righe,riga:rigaEvento,chip:'Eventi',pannello:'Eventi in sospeso',tono:'amb',sotto:'eventi non elaborati, fermi da oltre '+(F.eventi_non_elaborati?F.eventi_non_elaborati.ore:1)+' ora'});
      voce('fat',{dati:df,righe:df.righe,riga:function(d){return rigaDocumento(d,function(x){return 'emessa '+fa(x.data_riserva);});},chip:'Da fatturare',pannello:'Proforme senza fattura',tono:'amb',sotto:'proforme senza fattura collegata da oltre '+df.giorni+' giorni',vai:function(){vaiFatture({tipo:'proforma',stato:'creato,inviato_sdi,consegnato',da:giorniFa(365),a:giorniFa(df.giorni),ordine:'vecchi'});}});
      voce('pag',{dati:nt,righe:nt.righe,riga:function(d){return rigaDocumento(d,function(x){return x.fonte+' · '+giorno(x.data_riserva);});},chip:'Da verificare',pannello:'Pagamento non tracciato, da verificare',tono:'amb',sotto:'pagamento non tracciato: fatture degli ultimi '+nt.giorni+' giorni',vai:function(){vaiFatture({tipo:'fattura',fonte:nt.fonti.join(','),da:giorniFa(nt.giorni),ordine:'recenti'});}});
    }
    var gruppi=G.filter(function(g){return g.voci.length;});
    if(!gruppi.length)pg.appendChild(E('div',{class:'card of'},E('div',{class:'ok-riga'},[I('ok','s'),E('b',{text:'Niente da risolvere.'}),'Nessuna scadenza, ticket o documento in sospeso.'])));
    else{
      var riga=E('div',{class:'dr-gruppi'}),liste=E('div');
      gruppi.forEach(function(g){
        var idL='oggi-dr-'+g.id,wl=E('div',{class:'dr-liste',id:idL,hidden:!eEspanso(CH_OGGI,g.id)},g.voci.map(pannelloDr));
        var be=btnEspandi(CH_OGGI,g.id,g.nome,idL,function(si){wl.hidden=!si;});
        riga.appendChild(E('div',{class:'dr-g'},[
          E('div',{class:'dr-gh'},[E('span',{class:'cap',text:g.nome}),be]),
          E('div',{class:'dr-chips'},g.voci.map(function(o){
            return E('button',{type:'button',class:'dr-chip',title:o.sotto,on:{click:function(){if(o.vai)o.vai();else{if(be.getAttribute('aria-expanded')!=='true')be.click();be.focus();}}}},[E('b',{class:o.tono,text:num(o.dati.n)}),o.chip]);
          }))
        ]));
        liste.appendChild(wl);
      });
      pg.appendChild(E('div',{class:'card dr of'},[E('div',{class:'cap dr-top',text:'Da risolvere'}),riga,liste]));
    }

    // ---- 2. Fatturato (solo per chi vede gli importi)
    if(f)pg.appendChild(E('div',{class:'of'},cardFatturato(f)));

    // ---- 3. Clienti, ticket, ticket per stato e (nella vista Tutti) ripartizione per attività
    var rip=r.per_attivita&&r.per_attivita.length>1?ripartizione(r.per_attivita,Boolean(f),f?f.anno:null):null;
    pg.appendChild(E('div',{class:'oggi-r3'},[
      cardStat('Clienti',null,[
        statRiga('In anagrafica',num(cl.totali)),
        statRiga('Nuovi, 30 giorni',num(cl.nuovi_30g),dlDelta(cl.nuovi_30g,cl.nuovi_30g_precedenti,'alto')),
        statRiga('Con ticket aperti',num(cl.con_ticket_aperti))
      ]),
      cardStat('Ticket','30 giorni',[
        statRiga('Aperti ora',num(t.aperti)),
        statRiga('Risolti',num(t.risolti_30g),dlDelta(t.risolti_30g,t.risolti_30g_precedenti,'alto')),
        statRiga('Prima risposta',ore(t.prima_risposta_mediana_ore),dlDelta(t.prima_risposta_mediana_ore,t.prima_risposta_mediana_ore_precedente,'basso'),'Mediana, ultimi 30 giorni')
      ],E('div',{class:'gauges'},[anelloSla('Risposta',t.sla_risposta_pct),anelloSla('Risoluzione',t.sla_risoluzione_pct)])),
      E('div',{class:'card'},[E('div',{class:'h',text:'Ticket per stato'}),E('div',{class:'b'},donut({voci:t.per_stato,centro:'ticket',mappa:ST,mini:true}))]),
      rip
    ]));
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

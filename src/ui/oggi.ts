// Pagina "Oggi" (cosa richiede azione adesso, con grafico e misuratore SLA) e "Report" (pochi numeri con confronto sul periodo precedente).
// Componenti grafici in SVG puro (sparkline, area, ciambella, misuratore, barre). Niente dati di esempio: tutto arriva dall'API.
export const OGGI = String.raw`
var NS_SVG='http://www.w3.org/2000/svg';
function S2(tag,a,txt){var e=document.createElementNS(NS_SVG,tag);Object.keys(a||{}).forEach(function(k){e.setAttribute(k,a[k]);});if(txt!=null)e.textContent=txt;return e;}
/** Curva morbida (spline di Catmull-Rom convertita in Bézier) tra i punti [x,y]. */
function curva(pt){
  if(pt.length<2)return pt.length?'M'+pt[0][0]+','+pt[0][1]:'';
  var d='M'+pt[0][0]+','+pt[0][1];
  for(var i=0;i<pt.length-1;i++){
    var p0=pt[i-1]||pt[i],p1=pt[i],p2=pt[i+1],p3=pt[i+2]||p2,t=0.18;
    var lo=Math.min(p1[1],p2[1]),hi=Math.max(p1[1],p2[1]);
    // le maniglie restano tra i due valori: la curva non scende sotto zero né supera il massimo tra due punti
    var y1=Math.max(lo,Math.min(hi,p1[1]+(p2[1]-p0[1])*t)),y2=Math.max(lo,Math.min(hi,p2[1]-(p3[1]-p1[1])*t));
    d+=' C'+(p1[0]+(p2[0]-p0[0])*t)+','+y1+' '+(p2[0]-(p3[0]-p1[0])*t)+','+y2+' '+p2[0]+','+p2[1];
  }
  return d;
}
/** '2026-12-01' -> '01/12'; settimane e mesi restano come arrivano. */
function etichettaPeriodo(p){var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(p);return m?m[3]+'/'+m[2]:/^(\d{4})-(\d{2})$/.exec(p)?p.slice(5)+'/'+p.slice(2,4):p;}
function lunghezza(pt){var l=0;for(var i=1;i<pt.length;i++)l+=Math.hypot(pt[i][0]-pt[i-1][0],pt[i][1]-pt[i-1][1]);return Math.round(l*1.1)+10;}
/** Minigrafico per le card dei numeri. */
function spark(valori,colore){
  var W=160,H=34,max=Math.max.apply(null,valori.concat([1])),n=valori.length;
  if(n<2)return E('div',{class:'spk'});
  var pt=valori.map(function(v,i){return [i*(W/(n-1)),H-3-(H-8)*(v/max)];});
  var svg=S2('svg',{'class':'spk',viewBox:'0 0 '+W+' '+H,preserveAspectRatio:'none','aria-hidden':'true'});
  var id='g'+Math.floor(Math.random()*1e6);
  var defs=S2('defs');var lg=S2('linearGradient',{id:id,x1:0,y1:0,x2:0,y2:1});lg.appendChild(S2('stop',{offset:'0%','stop-color':colore||'var(--ch1)','stop-opacity':'.22'}));lg.appendChild(S2('stop',{offset:'100%','stop-color':colore||'var(--ch1)','stop-opacity':'0'}));defs.appendChild(lg);svg.appendChild(defs);
  var d=curva(pt);
  svg.appendChild(S2('path',{'class':'ar',d:d+' L'+W+','+H+' L0,'+H+' Z',fill:'url(#'+id+')'}));
  var l=S2('path',{'class':'l',d:d,stroke:colore||'var(--ch1)','stroke-width':2,fill:'none','stroke-linecap':'round','stroke-linejoin':'round','vector-effect':'non-scaling-stroke'});
  l.style.setProperty('--len',lunghezza(pt));svg.appendChild(l);
  return svg;
}
/** Grafico ad area con una o due serie: serie = [{chiave, nome, classe}], punti = [{periodo, ...}]. */
/** Ridisegna un grafico alla larghezza reale del contenitore (dopo il primo disegno). */
function adatta(box,disegna){
  function draw(w){box.textContent='';box.appendChild(disegna(w));}
  draw(720);
  if(window.requestAnimationFrame)requestAnimationFrame(function(){var w=box.clientWidth;if(w>240&&Math.abs(w-720)>30)draw(Math.round(w));});
  return box;
}
function areaChart(punti,serie,fmt){
  if(!punti.length||!punti.some(function(p){return serie.some(function(s){return p[s.chiave];});}))return vuoto('Nessun dato nel periodo','I numeri compaiono quando arrivano i dati dalle integrazioni.','report');
  return adatta(E('div',{class:'chw'}),function(W){return disegnaArea(W,punti,serie,fmt);});
}
function disegnaArea(W,punti,serie,fmt){
  var H=220,L=40,B=26,T0=10,R0=8,n=punti.length,max=1;
  punti.forEach(function(p){serie.forEach(function(s){max=Math.max(max,p[s.chiave]||0);});});
  max=Math.ceil(max*1.1);
  var svg=S2('svg',{'class':'ch',viewBox:'0 0 '+W+' '+H,role:'img','aria-label':serie.map(function(s){return s.nome;}).join(', ')});
  var defs=S2('defs');var lg=S2('linearGradient',{id:'ga',x1:0,y1:0,x2:0,y2:1});lg.appendChild(S2('stop',{'class':'s0',offset:'0%','stop-opacity':'.25'}));lg.appendChild(S2('stop',{'class':'s0',offset:'100%','stop-opacity':'0'}));defs.appendChild(lg);svg.appendChild(defs);
  [0,0.5,1].forEach(function(f){var y=T0+(H-B-T0)*(1-f);svg.appendChild(S2('line',{'class':'gr',x1:L,x2:W-R0,y1:y,y2:y}));svg.appendChild(S2('text',{x:L-8,y:y+4,'text-anchor':'end'},fmt?fmt(max*f):Math.round(max*f)));});
  var passo=(W-L-R0)/Math.max(n-1,1);
  function pts(chiave){return punti.map(function(p,i){return [L+i*passo,T0+(H-B-T0)*(1-(p[chiave]||0)/max)];});}
  serie.forEach(function(s,k){
    var pt=pts(s.chiave),d=curva(pt);
    if(k===0)svg.appendChild(S2('path',{'class':'ar',d:d+' L'+pt[pt.length-1][0]+','+(H-B)+' L'+pt[0][0]+','+(H-B)+' Z',fill:'url(#ga)'}));
    var l=S2('path',{'class':'l '+s.classe,d:d});l.style.setProperty('--len',lunghezza(pt));svg.appendChild(l);
  });
  var passoEt=Math.max(1,Math.ceil(n/8));
  punti.forEach(function(p,i){
    var x=L+i*passo;
    if(i%passoEt===0||i===n-1)svg.appendChild(S2('text',{x:x,y:H-6,'text-anchor':i===0?'start':i===n-1?'end':'middle'},etichettaPeriodo(p.periodo)));
    var tip=S2('title',{},p.periodo+' · '+serie.map(function(s){return s.nome+' '+(fmt?fmt(p[s.chiave]||0):(p[s.chiave]||0));}).join(' · '));
    var zona=S2('rect',{x:x-passo/2,y:T0,width:passo,height:H-B-T0,fill:'transparent'});zona.appendChild(tip);svg.appendChild(zona);
  });
  return E('div',null,[E('div',{class:'leg'},serie.map(function(s,k){return E('span',null,[E('i',{class:k?'b':'a'}),s.nome]);})),svg]);
}
/** Ciambella con legenda: righe = [{voce, n}]. */
function donut(righe,centro,mappa){
  var tot=righe.reduce(function(s,r){return s+r.n;},0);
  if(!righe.length||!tot)return vuoto('Nessun dato','','report');
  var R=44,C=2*Math.PI*R,svg=S2('svg',{viewBox:'0 0 120 120',role:'img','aria-label':centro||'Distribuzione'});
  svg.appendChild(S2('circle',{cx:60,cy:60,r:R,fill:'none','stroke-width':14,stroke:'var(--gryS)'}));
  var off=0;
  righe.slice(0,6).forEach(function(r,i){
    var len=C*(r.n/tot);
    var c=S2('circle',{'class':'arc c'+i,cx:60,cy:60,r:R,fill:'none','stroke-width':14,'stroke-dasharray':Math.max(len-1.5,0.5)+' '+C,'stroke-dashoffset':-off,transform:'rotate(-90 60 60)'});
    c.appendChild(S2('title',{},(mappa&&mappa[r.voce]?mappa[r.voce]:r.voce)+': '+r.n));svg.appendChild(c);off+=len;
  });
  svg.appendChild(S2('text',{'class':'t',x:60,y:62,'text-anchor':'middle'},num(tot)));
  svg.appendChild(S2('text',{'class':'u',x:60,y:78,'text-anchor':'middle'},centro||''));
  return E('div',{class:'donut'},[svg,E('div',{class:'lg-l'},righe.slice(0,6).map(function(r,i){return E('div',{class:'c'+i},[E('i'),mappa&&mappa[r.voce]?mappa[r.voce]:r.voce,E('b',{text:num(r.n)})]);}))]);
}
/** Anello per una percentuale (svg). */
function anello(pct){
  var R=42,C=2*Math.PI*R;
  var svg=S2('svg',{viewBox:'0 0 100 100',role:'img','aria-label':'Percentuale'});
  svg.appendChild(S2('circle',{'class':'bg',cx:50,cy:50,r:R,fill:'none','stroke-width':9}));
  svg.appendChild(S2('circle',{'class':'fg arc',cx:50,cy:50,r:R,fill:'none','stroke-width':9,'stroke-linecap':pct>0?'round':'butt','stroke-dasharray':(pct==null?0:C*pct/100)+' '+C,transform:'rotate(-90 50 50)'}));
  svg.appendChild(S2('text',{x:50,y:56,'text-anchor':'middle','font-size':20,'font-weight':650,fill:'var(--ink)','font-family':'inherit'},pct==null?'–':pct+'%'));
  return svg;
}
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
function pannelloLista(titolo,icona,righe,vediTutti,vuotoMsg,vuotoSotto){
  var c=E('div');
  if(righe.length)righe.forEach(function(r){c.appendChild(r);});else c.appendChild(vuoto(vuotoMsg,vuotoSotto,icona));
  return E('div',{class:'card sp0'},[E('div',{class:'h'},[titolo,E('span',{class:'sp'}),vediTutti?E('a',{href:'#',text:'Vedi tutti',on:{click:function(e){e.preventDefault();vediTutti();}}}):null]),E('div',{class:'b'},c)]);
}
function rigaTicket(t){
  var s=statoSla(t);
  return E('div',{class:'li',on:{click:function(){S.t.vista='tutti';vai('ticket/'+enc(t.ref));}}},[
    av(t.cliente_nome||t.cliente_email||t.business),
    E('div',{class:'tt'},[E('b',{text:t.oggetto}),E('span',{text:[t.cliente_nome||t.cliente_email||'',t.business,t.assegnato_a?'':'da assegnare'].filter(Boolean).join(' · ')})]),
    prio(t.priorita),s?tag(s.corto,s.tono):null
  ]);
}
function saluto(){var h=new Date().getHours();return h<6?'Buonanotte':h<13?'Buongiorno':h<18?'Buon pomeriggio':'Buonasera';}
function oggi(){
  var b=bz();
  var richieste=[
    api('/ticket-viste',{business:b}),
    api('/ticket',{business:b,stato:APERTI,ordine:'scadenza',limite:6,non_assegnati:'true'}),
    api('/ticket',{business:b,stato:APERTI,ordine:'scadenza',limite:5,assegnato:io()}),
    api('/attivita',{business:b,stato:'aperte',assegnato:io(),limite:200}),
    api('/opportunita',{business:b,ferme_giorni:14}),
    puo('fatture')?api('/documenti',{business:b,limite:5,ordine:'recenti'}):Promise.resolve(null),
    api('/kpi/panoramica',{business:b,giorni:14,granularita:'giorno'})
  ];
  return Promise.all(richieste).then(function(r){
    var c=r[0],daPrendere=r[1].ticket,miei=r[2].ticket,att=r[3].attivita,ferme=r[4].opportunita,docs=r[5],pano=r[6];
    var fine=new Date();fine.setHours(23,59,59,999);
    var oggiAtt=att.filter(function(x){return x.scadenza&&new Date(x.scadenza)<=fine;});
    var scadute=att.filter(function(x){return x.scaduta;}).length;
    var nome=(S.me.nome||'').split(' ')[0];
    var pg=pagina(saluto()+(nome?', '+nome:''),null,new Date().toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',timeZone:'Europe/Rome'}));
    pg.appendChild(E('div',{class:'kpis'},[
      kpiCard({titolo:'Ticket da prendere',icona:'ticket',tono:'acc',valoreNum:c.da_prendere,zero:true,sotto:c.non_assegnati+' non assegnati in tutto',vai:function(){S.t.vista='da_prendere';vai('ticket');}}),
      kpiCard({titolo:'SLA scaduti',icona:'allarme',tono:c.sla_scaduti?'red':'',valoreNum:c.sla_scaduti,rosso:c.sla_scaduti>0,zero:true,sotto:'richiedono una risposta subito',vai:function(){S.t.vista='sla_scaduti';vai('ticket');}}),
      kpiCard({titolo:'SLA a rischio',icona:'orologio',tono:c.sla_a_rischio?'amb':'',valoreNum:c.sla_a_rischio,zero:true,sotto:'scadono entro 4 ore',vai:function(){S.t.vista='sla_rischio';vai('ticket');}}),
      kpiCard({titolo:'Mie attività scadute',icona:'attivita',tono:scadute?'red':'',valoreNum:scadute,rosso:scadute>0,zero:true,sotto:oggiAtt.length+' in scadenza oggi',vai:function(){S.a={stato:'aperte',solo_mie:true};vai('crm/dafare');}})
    ]));
    var serie=pano.serie||[],t=pano.ticket;
    var grafico=E('div',{class:'card'},[E('div',{class:'h'},['Ticket negli ultimi 14 giorni',E('span',{class:'sp'}),E('a',{href:'#',text:'Report',on:{click:function(e){e.preventDefault();vai('report/ticket');}}})]),E('div',{class:'b'},areaChart(serie,[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1'},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2'}]))]);
    var misura=E('div',{class:'card'},[E('div',{class:'h',text:'SLA rispettato · ultimi 30 giorni'}),E('div',{class:'b col'},[E('div',{class:'skel t'}),E('div',{class:'skel t'})])]);
    api('/kpi/ticket',{business:b,giorni:30}).then(function(k){
      var tk=k.ticket,box=misura.querySelector('.b');box.textContent='';
      function riga(titolo,pct,desc){return E('div',{class:'gauge '+tonoPct(pct)},[anello(pct),E('div',null,[E('div',{class:'cap',text:titolo}),E('div',{class:'mut',text:pct==null?'Nessun ticket con SLA nel periodo':desc})])]);}
      box.appendChild(riga('Prima risposta',tk.sla_risposta_pct,'dei ticket con SLA hanno ricevuto risposta in tempo'));
      box.appendChild(riga('Risoluzione',tk.sla_risoluzione_pct,'dei ticket con SLA sono stati risolti in tempo'));
      if(tk.prima_risposta_mediana_ore!=null||tk.risoluzione_media_ore!=null)box.appendChild(E('div',{class:'mut'},'Prima risposta mediana '+ore(tk.prima_risposta_mediana_ore)+' · risoluzione media '+ore(tk.risoluzione_media_ore)));
    }).catch(function(){});
    pg.appendChild(E('div',{class:'grid g-oggi'},[grafico,misura]));
    var col=E('div',{class:'grid g2'});pg.appendChild(E('div',{class:'grid'},[col]));
    col.appendChild(pannelloLista('Da prendere o in scadenza','ticket',daPrendere.map(rigaTicket),function(){S.t.vista='non_assegnati';vai('ticket');},'Nessun ticket in attesa','Quando arriva una richiesta non assegnata compare qui.'));
    col.appendChild(pannelloLista('I miei ticket aperti','ticket',miei.map(rigaTicket),function(){S.t.vista='miei';vai('ticket');},'Nessun ticket assegnato a te','Assegnati un ticket dalla sua scheda o con il tasto A.'));
    col.appendChild(pannelloLista('Le mie attività di oggi','attivita',oggiAtt.slice(0,6).map(function(x){
      return E('div',{class:'li',on:{click:function(){if(x.cliente_task_id)vai('crm/clienti/'+enc(x.cliente_task_id));else vai('crm/dafare');}}},[
        E('input',{type:'checkbox','aria-label':'Fatta',on:{click:function(e){e.stopPropagation();},change:function(e){chiama('PATCH','/attivita/'+x.id,{completata:e.target.checked}).then(function(){avviso('Attività completata');aggiornaBadge();carica();}).catch(fallita);}}}),
        E('div',{class:'tt'},[E('b',{text:x.titolo}),E('span',{text:[TIPI[x.tipo]||x.tipo,x.cliente_nome].filter(Boolean).join(' · ')})]),
        x.scadenza?tag(data(x.scadenza),x.scaduta?'rosso':''):null
      ]);
    }),function(){S.a={stato:'aperte',solo_mie:true};vai('crm/dafare');},'Nessuna attività per oggi','Le attività si creano dalla scheda di un cliente o da Da fare.'));
    col.appendChild(pannelloLista('Trattative ferme da più di 14 giorni','trattativa',ferme.slice(0,5).map(function(o){
      return E('div',{class:'li',on:{click:function(){vai('crm/trattative');}}},[
        av(o.cliente_nome||o.titolo),E('div',{class:'tt'},[E('b',{text:o.titolo}),E('span',{text:[o.cliente_nome,o.business,FASI[o.fase]].filter(Boolean).join(' · ')})]),
        o.valore!=null?E('span',{class:'nb num',text:euro(o.valore)}):null
      ]);
    }),function(){vai('crm/trattative');},'Nessuna trattativa ferma','Le trattative non toccate da due settimane compaiono qui.'));
    if(docs)col.appendChild(pannelloLista('Ultimi documenti','documento',docs.documenti.map(function(d){
      return E('div',{class:'li',on:{click:function(){vai('fatture/'+enc(d.ref));}}},[
        av(d.cliente_nome||d.business),E('div',{class:'tt'},[E('b',{text:(d.tipo==='fattura'?'Fattura ':'Proforma ')+d.numero+'/'+d.anno+' · '+(d.cliente_nome||'')}),E('span',{text:giorno(d.data_riserva)+' · '+(d.business||'')})]),
        E('span',{class:'nb num',text:euro2(Number(d.totale))})
      ]);
    }),function(){vai('fatture');},'Nessun documento','I documenti compaiono quando Stripe, GoCardless o il portale li emettono.'));
    S.badge.ticket=c.da_prendere;S.badge.attivita=scadute;menu();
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
      pg.appendChild(E('div',{class:'grid g-oggi'},[card('Arrivati e risolti',areaChart(d.serie,[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1'},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2'}])),card('Aperti ora, per stato',donut(d.distribuzioni.per_stato,'aperti',ST))]));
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
      pg.appendChild(E('div',{class:'grid g-oggi'},[card('Fatturato nel tempo',areaChart(d.serie,[{chiave:'fatturato',nome:'Fatturato',classe:'ch1'}],function(x){return euro(x);})),card('Per attività',donut(perBus,'€'))]));
      pg.appendChild(card('Primi clienti per fatturato',fa2.top_clienti.length?barreOr(fa2.top_clienti.map(function(x){return {voce:x.nome,n:Math.round(x.fatturato)};})):vuoto('Nessun dato','','euro')));
    }
  });
}
`;

// Fatturazione: filtri (anche per pagamento), somma sulla selezione, importi per mese, dettaglio con stato pagata (azioni in fat-pagamenti.ts), CSV. L'emissione dal portale è di U-F2.
export const FATTURE = String.raw`
function parametriFatture(){var f=S.f;return {business:bz(),q:f.q,cliente:f.cliente,tipo:f.tipo,stato:f.stato,fonte:f.fonte,anno:f.anno,da:f.da,a:f.a,importo_min:f.min,importo_max:f.max,pagamento:f.pagamento,scadenza_da:f.scadenza_da,scadenza_a:f.scadenza_a,ordine:f.ordine||'recenti'};}
/** Colonne verticali per mese (12 valori). */
function colonneMesi(mesi){return adatta(E('div',{class:'chw'}),function(W){return disegnaColonne(W,mesi);});}
function disegnaColonne(W,mesi){
  var tot={};mesi.forEach(function(x){tot[x.mese]=(tot[x.mese]||0)+Number(x.totale);});
  var nomi=['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'],val0=nomi.map(function(n,i){return tot[(i<9?'0':'')+(i+1)]||0;});
  var max=Math.max.apply(null,val0.concat([1])),H=210,L=44,B=26,T0=10,bw=(W-L)/12;
  var svg=S2('svg',{'class':'ch',viewBox:'0 0 '+W+' '+H,role:'img','aria-label':'Importi per mese'});
  [0,0.5,1].forEach(function(f){var y=T0+(H-B-T0)*(1-f);svg.appendChild(S2('line',{'class':'gr',x1:L,x2:W,y1:y,y2:y}));svg.appendChild(S2('text',{x:L-8,y:y+4,'text-anchor':'end'},euro(max*f)));});
  val0.forEach(function(v,i){
    var h=(H-B-T0)*(v/max),x=L+i*bw+bw*0.2;
    var r=S2('rect',{'class':'bar1',x:x,y:H-B-h,width:bw*0.6,height:Math.max(h,0),rx:3});tipSu(r,nomi[i],'Importo',euro2(v));svg.appendChild(r);
    svg.appendChild(S2('text',{x:L+i*bw+bw/2,y:H-8,'text-anchor':'middle'},nomi[i]));
  });
  return svg;
}
/** Testo del filtro "Dal/Al": se coincide con un mese intero 'Dicembre 2026', altrimenti le date. */
function etichettaDate(da,a){
  var m=/^(\d{4})-(\d{2})-01$/.exec(da||'');
  if(m&&a&&intervalloMese(Number(m[1]),Number(m[2])).a===a)return MESI_L[Number(m[2])-1]+' '+m[1];
  return da&&a?giorno(da)+' – '+giorno(a):da?'dal '+giorno(da):'fino al '+giorno(a);
}
function fatture(){
  var f=S.f,R=rotta(),anni=[];
  for(var y=new Date().getFullYear();y>=new Date().getFullYear()-4;y--)anni.push([String(y),String(y)]);
  // Il filtro per cliente passa da ClickUp: se ClickUp non risponde il filtro si toglie e l'elenco si mostra comunque (con un avviso), invece di bloccare la pagina.
  var docs=function(){return api('/documenti',Object.assign(parametriFatture(),{limite:PAG,offset:f.offset||0}));};
  return Promise.all([docs().catch(function(e){
    if(f.cliente&&[400,500,501,502,503].indexOf(e.status)>=0){f.cliente='';f.offset=0;avviso('Il filtro per cliente non ha funzionato (ClickUp non risponde, campo cliente non trovato o testo non valido). Filtro tolto.',true);return docs();}
    throw e;
  }),api('/documenti-riepilogo',{business:bz(),anno:f.anno}),api('/viste',{sezione:'fatture'}).catch(function(){return {viste:[]};})]).then(function(r){
    var d=r[0],mesi=r[1].mesi;S.viste=r[2].viste;
    f.righe=(f.offset?(f.righe||[]):[]).concat(d.documenti);
    // Azioni della pagina: array estendibile. U-F2 vi aggiunge "Nuova fattura / proforma" (con puo('fattureScrive')) prima di pagina().
    var azioniPagina=[btn('Esporta',function(){var p=parametriFatture();delete p.ordine;scarica('/export/documenti',p);},'','scarica')];
    var pg=pagina('Fatturazione',azioniPagina);
    // Fatturato netto: fatture meno note di credito (il totale di una nota è positivo, #124).
    var annoTot=mesi.filter(function(x){return x.tipo==='fattura';}).reduce(function(s,x){return s+Number(x.totale);},0)-mesi.filter(function(x){return x.tipo==='nota_credito';}).reduce(function(s,x){return s+Number(x.totale);},0);
    var nFatt=mesi.filter(function(x){return x.tipo==='fattura';}).reduce(function(s,x){return s+x.n;},0);
    var nNote=mesi.filter(function(x){return x.tipo==='nota_credito';}).reduce(function(s,x){return s+x.n;},0);
    pg.appendChild(E('div',{class:'kpis'},[
      kpiCard({titolo:'Fatturato '+(f.anno||''),icona:'euro',tono:'grn',valore:euro(annoTot),sotto:nFatt+' fatture non annullate'+(nNote?', meno '+nNote+(nNote===1?' nota di credito':' note di credito'):'')}),
      kpiCard({titolo:'Documenti selezionati',icona:'documento',tono:'acc',valoreNum:d.totale,sotto:'con i filtri attuali'}),
      kpiCard({titolo:'Importo selezionato',icona:'trattativa',valore:euro2(d.somma),sotto:'annullati esclusi, prima del bollo'})
    ]));
    var rifai=function(){f.offset=0;carica();};
    var q=E('input',{type:'search',id:'f-q',value:f.q||'',placeholder:'Numero o riferimento','aria-label':'Cerca documenti'});
    q.addEventListener('keydown',function(e){if(e.key==='Enter'){f.q=q.value.trim();rifai();}});
    var qc=E('input',{type:'search',id:'f-cl',value:f.cliente||'',placeholder:'Cliente','aria-label':'Cerca per nome del cliente',maxlength:'100'});
    qc.addEventListener('keydown',function(e){if(e.key==='Enter'){var t=qc.value.trim();if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}f.cliente=t;rifai();}});
    var altri=btn('Date e importi'+((f.da||f.a||f.min||f.max||f.scadenza_da||f.scadenza_a)?' •':''),function(){
      modale('Date e importi',E('div',{class:'campi'},[campo('Dal',inp('f-da',f.da,'date')),campo('Al',inp('f-a',f.a,'date')),campo('Scadenza dal',inp('f-sd',f.scadenza_da,'date')),campo('Scadenza al',inp('f-sa',f.scadenza_a,'date')),campo('Importo da (€)',inp('f-min',f.min,'number',{step:'1'})),campo('Importo fino a (€)',inp('f-max',f.max,'number',{step:'1'}))]),[{testo:'Azzera',fn:function(){f.da=f.a=f.min=f.max=f.scadenza_da=f.scadenza_a='';chiudiModale();rifai();}},{testo:'Applica',pri:true,fn:function(){f.da=val('f-da');f.a=val('f-a');f.scadenza_da=val('f-sd');f.scadenza_a=val('f-sa');f.min=val('f-min');f.max=val('f-max');chiudiModale();rifai();}}]);
    },'sm','calendario');
    var corpo=E('tbody');
    f.righe.forEach(function(x){
      corpo.appendChild(E('tr',{class:'cl'+(x.stato==='annullato'?' ann':''),on:{click:function(){dettaglioDocumento(x.ref);}}},[
        E('td',{class:'nb'},E('b',null,E('button',{type:'button',class:'rl',text:(x.tipo==='fattura'?'Fattura ':x.tipo==='nota_credito'?'Nota di credito ':'Proforma ')+x.numero+'/'+x.anno,on:{click:function(ev){ev.stopPropagation();dettaglioDocumento(x.ref);}}}))),E('td',null,fat_cellaCliente(x,d.clienti_stato)),E('td',{class:'mut',text:giorno(x.data_riserva)}),
        E('td',{text:bizDoc(x.business)}),E('td',null,tag(x.fonte)),E('td',null,fat_stato(x,x.stato==='annullato'?'rosso':x.stato==='consegnato'?'verde':x.stato==='inviato_sdi'?'blu':'')),
        E('td',{class:'nb'},fat_cellaPagamento(x)),
        E('td',{class:'n num',text:euro2(Number(x.totale))})
      ]));
    });
    var tab=E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Documenti emessi'}),E('thead',null,E('tr',null,['Documento','Cliente','Data','Attività','Origine','Stato','Pagamento'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Importo'})]))),corpo]);
    var pn=E('div',{class:'card sp0'},[
      E('div',{class:'fbar'},[q,qc,
        fchip('Tipo',[['fattura','Fatture'],['proforma','Proforme'],['nota_credito','Note di credito']],f.tipo,function(v){f.tipo=v;rifai();}),
        fchip('Stato',Object.keys(DOCST).map(function(k){return [k,DOCST[k]];}).concat((d.stati_clickup||[]).map(function(n){return ['cu:'+n,n];})),f.stato,function(v){f.stato=v;rifai();}),
        fchip('Pagamento',FAT_PAGAMENTO_OPZ,f.pagamento,function(v){f.pagamento=v;rifai();}),
        fchip('Origine',[['stripe','Stripe'],['gocardless','GoCardless'],['clickup','ClickUp'],['dashboard','Portale'],['n8n','n8n'],['storico','Storico']],f.fonte,function(v){f.fonte=v;rifai();}),
        fchip('Anno',anni,f.anno,function(v){f.anno=v||String(new Date().getFullYear());rifai();}),
        altri,
        (f.da||f.a)?chipRimovibile('Periodo',etichettaDate(f.da,f.a),function(){f.da=f.a='';rifai();}):null,
        E('span',{class:'sp'}),
        fchip('Ordine',[['recenti','Più recenti'],['vecchi','Più vecchi'],['importo','Importo'],['numero','Numero']],f.ordine,function(v){f.ordine=v;rifai();}),
        barraViste('fatture',f,carica)
      ]),
      E('div',{class:'scroll'},tab)
    ]);
    if(!f.righe.length)pn.appendChild(vuoto('Nessun documento con questi filtri','I documenti compaiono quando Stripe, GoCardless, n8n o il portale li emettono.','fatture'));
    if(f.righe.length<d.totale)pn.appendChild(E('div',{class:'more'},btn('Carica altri ('+num(d.totale-f.righe.length)+')',function(){f.offset=f.righe.length;carica();},'sm')));
    var sistemare=fat_daSistemare(d.da_sistemare,d.senza_numero);if(sistemare)pg.appendChild(sistemare);
    pg.appendChild(E('div',{class:'col'},[pn,E('div',{class:'card'},[E('div',{class:'h',text:'Importi per mese'+(f.anno?', '+f.anno:'')}),E('div',{class:'b'},colonneMesi(mesi))])]));
    S.tasti=null;
    if(R.sub)dettaglioDocumento(R.sub);
    if(d.aggiornamento)fat_attendiClickUp();
  });
}
/**
 * La pagina è già a schermo con i dati del DB: quando la lettura di ClickUp finisce si ricarica, ma solo se non si sta facendo altro
 * (dettaglio o finestra aperti, un campo in uso, altre righe già caricate).
 */
function fat_attendiClickUp(){
  var giro=S.giroFatture=(S.giroFatture||0)+1;
  api('/documenti-aggiornamento').then(function(){
    var a=document.activeElement;
    if(giro!==S.giroFatture||rotta().sez!=='fatture'||rotta().sub||!$('#modale').hidden||!$('#dettaglio').hidden||S.f.offset||(a&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)))return;
    carica();
  }).catch(function(){});
}
/** Stato mostrato (#191): quello di ClickUp per i documenti con la task; con ClickUp non raggiungibile "Non verificato" e l'ora dell'ultima lettura. */
function fat_stato(x,tono){
  var c=x.clickup;
  if(!c)return E('span',{class:'dot '+tono,text:DOCST[x.stato]||x.stato});
  if(c.verificato)return E('span',{class:'dot',text:c.stato});
  return E('span',{class:'mut',text:'Non verificato'+(c.letto_il?' · ultima lettura '+data(c.letto_il):'')});
}
function fat_link(url,n){return E('a',{href:url,target:'_blank',rel:'noopener noreferrer',text:'Apri in ClickUp'+(n?' '+n:'')});}
/** Un documento dello storico ancora aperto si gestisce in ClickUp: al posto dei pulsanti il collegamento. */
function fat_apriStorico(d){
  if(d.fonte!=='storico'||!d.clickup||d.stato==='annullato')return null;
  var aperto=d.tipo==='proforma'?d.stato==='creato'&&!d.fattura_collegata&&!d.clickup.fatturata:d.tipo==='fattura'&&!d.data_pagamento;
  return aperto?E('div',null,fat_link(d.clickup.url)):null;
}
/** Documenti di ClickUp da sistemare (solo owner): le task con lo stesso numero stanno in una voce sola. Nomi letti da ClickUp, non salvati. */
function fat_daSistemare(voci,senzaNumero){
  voci=voci||[];
  if(!voci.length&&!senzaNumero)return null;
  var gruppi=[],per={};
  voci.forEach(function(v){
    var k=v.numero!=null?[v.tipo,v.anno,v.numero].join('|'):null,g=k&&per[k];
    if(!g){g={v:v,voci:[]};gruppi.push(g);if(k)per[k]=g;}
    g.voci.push(v);
  });
  var uniche=function(x){return x.filter(function(t,i){return t&&x.indexOf(t)===i;});};
  return E('div',{class:'card'},[E('div',{class:'h',text:'Da sistemare in ClickUp'+(gruppi.length?' ('+gruppi.length+')':'')}),gruppi.length?E('ul',{class:'b ds'},gruppi.map(function(g){
    var v=g.v,nome=(v.tipo==='fattura'?'Fattura ':v.tipo==='proforma'?'Proforma ':v.tipo==='nota_credito'?'Nota di credito ':'')+(v.numero!=null?v.numero+(v.anno?'/'+v.anno:''):'');
    var chi=uniche(g.voci.map(function(x){return [x.documento,x.cliente].filter(Boolean).join(' · ');}));
    var motivi=uniche(g.voci.map(function(x){return x.motivo;})),azioni=uniche(g.voci.map(function(x){return x.cosa;}));
    var link=uniche(g.voci.map(function(x){return x.url;}));
    return E('li',null,[
      E('div',null,[nome?E('b',{text:nome}):null].concat(chi.map(function(t){return E('div',{text:t});}))),
      E('div',null,[E('div',{class:'mut',text:motivi.join(', ')}),E('div',{text:azioni.join(', ')})]),
      E('div',{class:'ln'},link.map(function(u,i){
        var a=fat_link(u,link.length>1?i+1:0);
        return g.voci.some(function(x){return x.url===u&&x.archiviata;})?E('span',null,[a,E('span',{class:'mut',text:' archiviata'})]):a;
      }))
    ]);
  })):null,senzaNumero?E('div',{class:'b mut',text:senzaNumero+' task senza numero'}):null]);
}
/** Cella "Cliente" dell'elenco: il nome letto da ClickUp, "non disponibile" se ClickUp non risponde, altrimenti un trattino (per il lettore di schermo: "Nessun cliente"). Mai dal DB. */
function fat_cellaCliente(x,stato){
  if(x.cliente)return E('span',{text:x.cliente});
  if(stato==='non_disponibile')return E('span',{class:'mut',text:'non disponibile'});
  return E('span',{class:'mut'},[E('span',{'aria-hidden':'true',text:'—'}),E('span',{class:'sr',text:'Nessun cliente collegato'})]);
}
/** Sezione "Cliente" del dettaglio: nome, P.IVA ed email letti da ClickUp (mai salvati). Un campo che manca o non è affidabile resta un trattino. */
function fat_cliente(d){
  var corpo;
  if(d.cliente_stato==='non_disponibile')corpo=E('div',{class:'mut',text:'Dati del cliente non disponibili: ClickUp non risponde o non è configurato.'});
  else{
    var s=d.scheda_cliente||{},v=function(x){return x?x:E('span',{class:'mut'},[E('span',{'aria-hidden':'true',text:'—'}),E('span',{class:'sr',text:'non indicato'})]);};
    corpo=kv([['Nome',v(s.nome)],['P.IVA',v(s.partita_iva)],['Email',v(s.email)]]);
  }
  return E('div',null,[E('div',{class:'cap',text:'Cliente'}),corpo]);
}
/** Cella "Pagamento" dell'elenco: tag dello stato e, sotto, la scadenza (o la data di incasso se pagata). Proforme e annullati: niente. */
function fat_cellaPagamento(x){
  var t=fat_tagPagamento(x.stato_pagamento);
  if(!t)return null;
  var d=x.stato_pagamento==='pagata'?(x.data_pagamento?'il '+fat_giorno(x.data_pagamento):''):(x.scadenza?'scade il '+fat_giorno(x.scadenza):'');
  return E('span',{class:'cm'},E('span',null,[t,d?E('span',{class:'s',text:d}):null]));
}
/** Riga "Nota di credito" del dettaglio di una fattura che l'ha già: il link apre il dettaglio della nota. */
function nc_collegata(nc){
  if(!nc)return null;
  return ['Nota di credito',E('a',{href:'#/fatture/'+enc(nc.ref),text:'Nota di credito '+nc.numero+'/'+nc.anno,on:{click:function(ev){ev.preventDefault();dettaglioDocumento(nc.ref);}}})];
}
/** Riga "Fattura" del dettaglio di una proforma già convertita: il link apre il dettaglio di quella fattura. */
function fat_collegata(fc){
  if(!fc)return null;
  return ['Fattura',E('a',{href:'#/fatture/'+enc(fc.ref),text:'Convertita in fattura '+fc.numero+'/'+fc.anno,on:{click:function(ev){ev.preventDefault();dettaglioDocumento(fc.ref);}}})];
}
function dettaglioDocumento(ref){
  return api('/documenti/'+enc(ref)).then(function(d){
    // Del documento il DB ha solo numero, data, stato, totale e attività (#84); il cliente (nome, P.IVA, email) è letto da ClickUp e non è salvato; le righe non ci sono.
    var corpo=E('div',{class:'col'},[
      E('div',{class:'row w'},[fat_stato(d,d.stato==='annullato'?'rosso':'verde'),fat_tagPagamento(d.stato_pagamento),tag(bizDoc(d.business),'blu'),tag(d.fonte)]),
      kv([['Riferimento',d.ref],['Data',data(d.data_riserva)],['Totale (prima del bollo)',euro2(Number(d.totale))],
        fat_collegata(d.fattura_collegata),nc_collegata(d.nota_credito_collegata),d.note_annullo?['Annullo',sdi_annulloTesto(d.note_annullo)]:null]),
      fat_cliente(d),
      fat_apriStorico(d),
      fat_blocco(d),
      sdi_blocco(d),
      sdi_copiaBlocco(d),
      sdi_annullo(d),
      nc_blocco(d),
      E('div',null,[E('div',{class:'cap',text:'Storico stati'}),d.storico.length?d.storico.map(function(s){return E('div',{class:'mut',text:data(s.quando)+' · '+(s.da_stato||'—')+' → '+s.a_stato});}):'Nessun passaggio.'])
    ]);
    drawer(fat_nomeDoc(d),corpo);
    fat_hash(d.ref);fat_osservaChiusura();
  }).catch(function(e){
    // Un indirizzo con un riferimento che non si apre (documento inesistente o fuori ambito) non deve restare nella barra.
    if(rotta().sez==='fatture'&&rotta().sub===ref)history.replaceState(null,'','#/fatture');
    fallita(e);
  });
}
`;

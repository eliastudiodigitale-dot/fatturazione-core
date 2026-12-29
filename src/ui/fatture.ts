// Fatturazione: filtri (anche per pagamento), importi per mese, dettaglio con stato pagata (azioni in fat-pagamenti.ts), CSV. L'emissione dal portale è di U-F2.
export const FATTURE = String.raw`
function parametriFatture(){var f=S.f,gr=f.gruppo,scelti=String(gr||'').split(',');
  // "Tutto tranne le annullate": con le altre quattro accese restano anche le righe "Non verificato", che non hanno un gruppo.
  if(scelti.length===4&&scelti.indexOf('annullato')<0)gr+=',non_verificato';
  return {business:bz(),q:f.q,cliente:f.cliente,tipo:f.tipo,stato:f.stato,gruppo:gr,fonte:f.fonte,anno:f.anno,da:f.da,a:f.a,importo_min:f.min,importo_max:f.max,pagamento:f.pagamento,ordine:f.ordine||'recenti'};}
/** Colonne verticali per mese (12 valori). */
function colonneMesi(mesi){return adatta(E('div',{class:'chw'}),function(W){return disegnaColonne(W,mesi);});}
function disegnaColonne(W,mesi){
  // Stessa regola del Fatturato (#204): fatture meno note di credito, mai proforme.
  var tot={};mesi.forEach(function(x){var segno=x.tipo==='fattura'?1:x.tipo==='nota_credito'?-1:0;tot[x.mese]=(tot[x.mese]||0)+segno*Number(x.totale);});
  var nomi=['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'],val0=nomi.map(function(n,i){return tot[(i<9?'0':'')+(i+1)]||0;});
  var max=Math.max.apply(null,val0.concat([1])),H=210,L=44,B=26,T0=10,bw=(W-L)/12;
  var svg=S2('svg',{'class':'ch',viewBox:'0 0 '+W+' '+H,role:'img','aria-label':'Fatturato per mese'});
  [0,0.5,1].forEach(function(f){var y=T0+(H-B-T0)*(1-f);svg.appendChild(S2('line',{'class':'gr',x1:L,x2:W,y1:y,y2:y}));svg.appendChild(S2('text',{x:L-8,y:y+4,'text-anchor':'end'},euro(max*f)));});
  val0.forEach(function(v,i){
    var h=(H-B-T0)*(v/max),x=L+i*bw+bw*0.2;
    var r=S2('rect',{'class':'bar1',x:x,y:H-B-h,width:bw*0.6,height:Math.max(h,0),rx:3});tipSu(r,nomi[i],'Fatturato',euro2(v));svg.appendChild(r);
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
var FAT_TONI={bozza:'',da_pagare:'ambra',pagato:'verde',completo:'blu',annullato:'rosso'};
var FAT_TIPI=[['','Tutti'],['proforma','Proforme'],['fattura','Fatture'],['nota_credito','Note']];
/* Gruppi che un valore del DB può avere: serve a nominare i filtri arrivati da un collegamento di Oggi o da una vista salvata. */
var FAT_STATO_DB={riservato:['bozza'],creato:['bozza','da_pagare','pagato','completo'],inviato_sdi:['pagato','completo'],consegnato:['pagato','completo'],annullato:['annullato']};
function fat_etichettaStato(v){
  var gruppi=[],noti=String(v).split(',').every(function(s){
    if(!Object.prototype.hasOwnProperty.call(FAT_STATO_DB,s))return false;
    FAT_STATO_DB[s].forEach(function(g){if(gruppi.indexOf(g)<0)gruppi.push(g);});
    return true;
  });
  return noti?gruppi.map(function(g){return DOCST[g];}).join(', '):'vista salvata';
}
/* Origini mostrate (#212): tutto ciò che non è Stripe o GoCardless sta sotto ClickUp; il servizio filtra con la stessa regola. */
var FAT_ORIGINI=[['stripe','Stripe'],['gocardless','GoCardless'],['clickup','ClickUp']];
function fat_origine(v){
  if(!v)return v;
  return String(v).split(',').map(function(x){return x==='stripe'||x==='gocardless'?x:'clickup';}).filter(function(x,i,l){return l.indexOf(x)===i;}).join(',');
}
function fat_nomeOrigine(v){var k=fat_origine(v)||'clickup';return FAT_ORIGINI.filter(function(x){return x[0]===k;})[0][1];}
/** Dopo il clic su una pillola: la accende o la spegne e restituisce i valori accesi, con la virgola. '' = "Tutti" (nessuna accesa, o tutte). */
function fat_alterna(accesi,k,voci){
  if(!k)return '';
  var l=accesi?String(accesi).split(','):[];
  var n=voci.map(function(x){return x[0];}).filter(function(v){return v&&(v===k)!==(l.indexOf(v)>=0);});
  return n.length===voci.length-1?'':n.join(',');
}
/** Pillole di un filtro a scelta multipla (con il segno di spunta sulle accese). segna() aggiorna i pulsanti senza rifarli, così il fuoco resta dov'è. */
function fat_pillole(legenda,voci,acceso,scegli){
  var bt=voci.map(function(x){return E('button',{type:'button',class:'fchip','data-p':legenda+':'+x[0],on:{click:function(){scegli(x[0]);}}});});
  var fs=E('fieldset',{class:'av-gruppo'},[E('legend',{text:legenda})].concat(bt));
  fs.segna=function(){
    var v=acceso();
    voci.forEach(function(x,i){
      var on=v===x[0]||Boolean(x[0]&&v&&String(v).split(',').indexOf(x[0])>=0),b=bt[i];
      b.className='fchip'+(on?' on':'');b.setAttribute('aria-pressed',on?'true':'false');
      b.textContent='';if(on)b.appendChild(I('fatto','s'));b.appendChild(T(x[1]));
    });
  };
  fs.segna();
  return fs;
}
function fat_doppio(x){return x.numero_doppio?E('span',null,[T(' '),tag('Numero doppio','ambra')]):null;}
/** Task di ClickUp con un numero doppio che nel portale non c'è (#194): solo lettura, con il collegamento; nessun dettaglio e nessuna azione. */
function fat_rigaClickUp(x,clientiStato){
  return E('tr',{class:x.gruppo==='annullato'?'ann':''},[
    E('td',{class:'nb'},[E('b',{text:(x.tipo==='fattura'?'Fattura ':'Proforma ')+x.numero+'/'+x.anno}),fat_doppio(x)]),E('td',null,fat_cellaCliente(x,clientiStato)),E('td',{class:'mut',text:giorno(x.data_riserva)}),
    E('td',{text:bizDoc(x.business)}),E('td',null,fat_link(x.url)),E('td',null,fat_stato(x)),
    E('td'),
    E('td',{class:'n num',text:x.totale==null?'-':euro2(x.totale)})
  ]);
}
function fat_riga(x,clientiStato){
  return E('tr',{class:'cl'+(x.gruppo==='annullato'?' ann':''),on:{click:function(){dettaglioDocumento(x.ref);}}},[
    E('td',{class:'nb'},[E('b',null,E('button',{type:'button',class:'rl',text:(x.tipo==='fattura'?'Fattura ':x.tipo==='nota_credito'?'Nota di credito ':'Proforma ')+x.numero+'/'+x.anno,on:{click:function(ev){ev.stopPropagation();dettaglioDocumento(x.ref);}}})),fat_doppio(x)]),E('td',null,fat_cellaCliente(x,clientiStato)),E('td',{class:'mut',text:giorno(x.data_riserva)}),
    E('td',{text:bizDoc(x.business)}),E('td',null,tag(fat_nomeOrigine(x.fonte))),E('td',null,fat_stato(x)),
    E('td',{class:'nb'},fat_cellaPagamento(x)),
    E('td',{class:'n num',text:euro2(Number(x.totale))})
  ]);
}
function fatture(){
  var f=S.f,R=rotta(),anni=[];
  f.pagamento=fat_pagamento(f.pagamento);
  f.fonte=fat_origine(f.fonte);
  // Solo "Carica altri" accoda: ogni altro caricamento (attività cambiata, ritorno nella sezione, Modifica) riparte dalla prima pagina.
  if(!S.fatAccoda){f.offset=0;f.righe=[];}
  S.fatAccoda=false;
  for(var y=new Date().getFullYear();y>=new Date().getFullYear()-4;y--)anni.push([String(y),String(y)]);
  // Ogni richiesta dell'elenco ha un numero: la risposta di una richiesta superata non si disegna.
  var mio=S.fatSeq=(S.fatSeq||0)+1;
  // Il filtro per cliente passa da ClickUp: se ClickUp non risponde il filtro si toglie e l'elenco si mostra comunque (con un avviso), invece di bloccare la pagina.
  var docs=function(){return api('/documenti',Object.assign(parametriFatture(),{limite:PAG,offset:f.offset||0}));};
  // Rilegge dall'inizio le righe già a schermo ("Carica altri"), a blocchi di 200 che è il massimo del servizio.
  var docsFino=function(quanti){
    var tutto=null;
    function passo(da){
      return api('/documenti',Object.assign(parametriFatture(),{limite:Math.min(200,quanti-da),offset:da})).then(function(x){
        if(tutto)tutto.documenti=tutto.documenti.concat(x.documenti);else tutto=x;
        var n=tutto.documenti.length;
        return n<quanti&&n<x.totale&&x.documenti.length?passo(n):tutto;
      });
    }
    return passo(0);
  };
  return Promise.all([docs().catch(function(e){
    if(f.cliente&&[400,500,501,502,503].indexOf(e.status)>=0){f.cliente='';f.offset=0;avviso('Il filtro per cliente non ha funzionato (ClickUp non risponde, campo cliente non trovato o testo non valido). Filtro tolto.',true);return docs();}
    throw e;
  }),api('/documenti-riepilogo',{business:bz(),anno:f.anno}),api('/viste',{sezione:'fatture'}).catch(function(){return {viste:[]};})]).then(function(r){
    if(mio!==S.fatSeq)return;
    var d=r[0],mesi=r[1].mesi;S.viste=r[2].viste;
    f.righe=(f.offset?(f.righe||[]):[]).concat(d.documenti);
    // Il riepilogo per mese è di un anno solo: con "Tutti" resta quello in corso, e il titolo lo dice.
    var annoMesi=f.anno||String(new Date().getFullYear());
    // Azioni della pagina: array estendibile. U-F2 vi aggiunge "Nuova fattura / proforma" (con puo('fattureScrive')) prima di pagina().
    var aggiorna=btn('Aggiorna',function(){fat_aggiorna(aggiorna);},'','riapri');
    var azioniPagina=[btn('Esporta',function(){var p=parametriFatture();delete p.ordine;scarica('/export/documenti',p);},'','scarica'),aggiorna];
    var pg=pagina('Fatturazione',azioniPagina);
    // Fatturato netto: fatture meno note di credito (il totale di una nota è positivo, #124).
    var cardF=function(m){
      var annoTot=m.filter(function(x){return x.tipo==='fattura';}).reduce(function(s,x){return s+Number(x.totale);},0)-m.filter(function(x){return x.tipo==='nota_credito';}).reduce(function(s,x){return s+Number(x.totale);},0);
      var nFatt=m.filter(function(x){return x.tipo==='fattura';}).reduce(function(s,x){return s+x.n;},0);
      var nNote=m.filter(function(x){return x.tipo==='nota_credito';}).reduce(function(s,x){return s+x.n;},0);
      return kpiCard({titolo:'Fatturato '+annoMesi,icona:'euro',tono:'grn',valore:euro(annoTot),sotto:nFatt+' fatture non annullate'+(nNote?', meno '+nNote+(nNote===1?' nota di credito':' note di credito'):'')});
    };
    var cardN=function(x){return kpiCard({titolo:'Documenti selezionati',icona:'documento',tono:'acc',valoreNum:x.totale,sotto:'con i filtri attuali'});};
    var kN=cardN(d);
    var kF=cardF(mesi),grafico=E('div',{class:'b'},colonneMesi(mesi));
    var kpis=E('div',{class:'kpis fat-kpis'},[kF,kN]);
    pg.appendChild(kpis);
    var rifai=function(){f.offset=0;carica();};
    var q=E('input',{type:'search',id:'f-q',value:f.q||'',placeholder:'Numero o riferimento','aria-label':'Cerca documenti'});
    q.addEventListener('keydown',function(e){if(e.key==='Enter'){f.q=q.value.trim();rifai();}});
    var qc=E('input',{type:'search',id:'f-cl',value:f.cliente||'',placeholder:'Cliente','aria-label':'Cerca per nome del cliente',maxlength:'100'});
    qc.addEventListener('keydown',function(e){if(e.key==='Enter'){var t=qc.value.trim();if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}f.cliente=t;rifai();}});
    var altri=btn('Date e importi'+((f.da||f.a||f.min||f.max)?' •':''),function(){
      modale('Date e importi',E('div',{class:'campi'},[campo('Dal',inp('f-da',f.da,'date')),campo('Al',inp('f-a',f.a,'date')),campo('Importo da (€)',inp('f-min',f.min,'number',{step:'1'})),campo('Importo fino a (€)',inp('f-max',f.max,'number',{step:'1'}))]),[{testo:'Azzera',fn:function(){f.da=f.a=f.min=f.max='';chiudiModale();rifai();}},{testo:'Applica',pri:true,fn:function(){f.da=val('f-da');f.a=val('f-a');f.min=val('f-min');f.max=val('f-max');chiudiModale();rifai();}}]);
    },'sm','calendario');
    var corpo=E('tbody');
    var tab=E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Documenti emessi'}),E('thead',null,E('tr',null,['Documento','Cliente','Data','Attività','Origine','Stato','Pagamento'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Importo'})]))),corpo]);
    // Pillole Tipo e Stato: ricaricano solo l'elenco (righe e conteggio), non riepilogo, viste e pagina.
    var mostrato={tipo:f.tipo,gruppo:f.gruppo,stato:f.stato},ultimo=d;
    var pTipo=fat_pillole('Tipo',FAT_TIPI,function(){return f.tipo||'';},function(v){var n=fat_alterna(f.tipo,v,FAT_TIPI);if((f.tipo||'')!==n){f.tipo=n;elenco();}});
    var vociStato=[['','Tutti']].concat(Object.keys(DOCST).map(function(k){return [k,DOCST[k]];}));
    var pStato=fat_pillole('Stato',vociStato,function(){return f.stato?null:f.gruppo||'';},function(v){
      var n=fat_alterna(f.stato?'':f.gruppo,v,vociStato);
      if(f.stato||(f.gruppo||'')!==n){f.gruppo=n;f.stato='';elenco();}
    });
    var daFuori=E('span'),segnaDaFuori=function(){
      daFuori.textContent='';daFuori.hidden=!f.stato;
      if(f.stato)daFuori.appendChild(chipRimovibile('Stato',fat_etichettaStato(f.stato),function(){f.stato='';rifai();}));
    };
    var vuotoBox=E('div'),altriBox=E('div'),sisBox=E('div');
    var disegna=function(x){
      var soloCu=x.solo_clickup||[];
      corpo.textContent='';soloCu.forEach(function(r){corpo.appendChild(fat_rigaClickUp(r,x.clienti_stato));});
      f.righe.forEach(function(r){corpo.appendChild(fat_riga(r,x.clienti_stato));});
      vuotoBox.textContent='';
      if(!f.righe.length&&!soloCu.length)vuotoBox.appendChild(vuoto('Nessun documento con questi filtri','','fatture'));
      altriBox.textContent='';
      if(f.righe.length<x.totale)altriBox.appendChild(E('div',{class:'more'},btn('Carica altri ('+num(x.totale-f.righe.length)+')',function(){f.offset=f.righe.length;S.fatAccoda=true;carica();},'sm')));
      var sistemare=fat_daSistemare(x.da_sistemare,x.senza_numero);
      sisBox.textContent='';sisBox.hidden=!sistemare;if(sistemare)sisBox.appendChild(sistemare);
    };
    var segna=function(){pTipo.segna();pStato.segna();segnaDaFuori();};
    // tieni: dopo "Aggiorna" restano le righe caricate con "Carica altri"; un clic sulle pillole riparte dalla prima pagina.
    var elenco=function(silenzioso,tieni){
      var n=S.fatSeq=(S.fatSeq||0)+1;
      var quanti=tieni&&f.offset?f.righe.length:0;
      if(!quanti)f.offset=0;
      segna();
      // Le righe a schermo sono del filtro precedente: finché non arriva la risposta non si possono estendere.
      altriBox.textContent='';
      (quanti?docsFino(quanti):docs()).then(function(x){
        if(n!==S.fatSeq||rotta().sez!=='fatture')return;
        ultimo=x;mostrato={tipo:f.tipo,gruppo:f.gruppo,stato:f.stato};f.righe=x.documenti;qc.value=f.cliente||'';
        var nN=cardN(x);kpis.replaceChild(nN,kN);kN=nN;
        disegna(x);
        if(!silenzioso)annuncia(num(x.totale)+(x.totale===1?' documento':' documenti'),false);
        if(x.aggiornamento)fat_attendiClickUp();
      }).catch(function(e){
        if(n!==S.fatSeq||rotta().sez!=='fatture')return;
        f.tipo=mostrato.tipo;f.gruppo=mostrato.gruppo;f.stato=mostrato.stato;segna();disegna(ultimo);fallita(e);
      });
    };
    S.fatElenco=elenco;
    // "Aggiorna": Fatturato e grafico. Hanno un numero loro, così un clic su una pillola nel frattempo non li lascia vecchi.
    S.fatRiepilogo=function(){
      var n=S.fatRie=(S.fatRie||0)+1;
      api('/documenti-riepilogo',{business:bz(),anno:f.anno}).then(function(x){
        if(n!==S.fatRie||rotta().sez!=='fatture')return;
        var nF=cardF(x.mesi);kpis.replaceChild(nF,kF);kF=nF;
        grafico.textContent='';grafico.appendChild(colonneMesi(x.mesi));
      }).catch(fallita);
    };
    segnaDaFuori();
    var pn=E('div',{class:'card sp0'},[
      E('div',{class:'fat-pillole'},[pTipo,pStato]),
      E('div',{class:'fbar'},[q,qc,
        daFuori,
        fchip('Pagamento',FAT_PAGAMENTO_OPZ,f.pagamento,function(v){f.pagamento=v;rifai();}),
        fchip('Origine',FAT_ORIGINI,f.fonte,function(v){f.fonte=v;rifai();}),
        fchip('Anno',anni,f.anno,function(v){f.anno=v;rifai();}),
        altri,
        (f.da||f.a)?chipRimovibile('Periodo',etichettaDate(f.da,f.a),function(){f.da=f.a='';rifai();}):null,
        E('span',{class:'sp'}),
        fchip('Ordine',[['recenti','Più recenti'],['vecchi','Più vecchi'],['importo','Importo'],['numero','Numero']],f.ordine,function(v){f.ordine=v;rifai();}),
        barraViste('fatture',f,carica)
      ]),
      E('div',{class:'scroll'},tab),
      vuotoBox,
      altriBox
    ]);
    disegna(d);
    pg.appendChild(sisBox);
    pg.appendChild(E('div',{class:'col'},[pn,E('div',{class:'card'},[E('div',{class:'h',text:'Fatturato per mese, '+annoMesi}),grafico])]));
    S.tasti=null;
    if(R.sub)dettaglioDocumento(R.sub);
    if(d.aggiornamento)fat_attendiClickUp();
  });
}
var FAT_ESITI={aggiornato:'Dati aggiornati da ClickUp',recente:'ClickUp letto pochi secondi fa. Per le ultime modifiche riprova tra 30 secondi.',clickup_non_risponde:'ClickUp non risponde: restano i dati di prima',lettura_non_usata:'Lettura di ClickUp non usata: controlla gli Avvisi'};
/**
 * "Aggiorna": il servizio rilegge ClickUp, poi si ricaricano elenco, "Da sistemare", Fatturato e grafico (filtri e fuoco restano). Il pulsante è disabilitato
 * con aria-disabled, non con disabled, che farebbe perdere il fuoco.
 */
function fat_aggiorna(b){
  if(S.fatAggiorna)return;
  S.fatAggiorna=true;b.setAttribute('aria-disabled','true');b.setAttribute('aria-busy','true');
  function fine(){S.fatAggiorna=false;b.removeAttribute('aria-disabled');b.removeAttribute('aria-busy');}
  chiama('POST','/documenti-aggiornamento').then(function(r){
    fine();
    if(rotta().sez!=='fatture'||!S.fatElenco)return;
    S.fatElenco(true,true);S.fatRiepilogo();
    avviso(FAT_ESITI[r.esito]||'Aggiornamento non riuscito',r.esito!=='aggiornato'&&r.esito!=='recente');
  }).catch(function(e){fine();fallita(e);});
}
/**
 * La pagina è già a schermo con i dati del DB: quando la lettura di ClickUp finisce si ricarica, ma solo se non si sta facendo altro
 * (dettaglio o finestra aperti, un campo in uso, altre righe già caricate).
 */
function fat_attendiClickUp(){
  var giro=S.giroFatture=(S.giroFatture||0)+1;
  api('/documenti-aggiornamento',undefined,{sfondo:true}).then(function(){
    var a=document.activeElement;
    if(giro!==S.giroFatture||rotta().sez!=='fatture'||rotta().sub||!$('#modale').hidden||!$('#dettaglio').hidden||S.f.offset||(a&&/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)))return;
    // Con il fuoco su una pillola si ridisegna solo l'elenco, così il fuoco non si perde.
    if(a&&a.getAttribute&&a.getAttribute('data-p')&&S.fatElenco){S.fatElenco(true);S.fatRiepilogo();}
    else carica();
  }).catch(function(){});
}
/** Stato mostrato (#197): il gruppo calcolato dal servizio; senza gruppo "Non verificato" (e, con ClickUp non raggiungibile, l'ora dell'ultima lettura). */
function fat_stato(x){
  if(x.gruppo)return E('span',{class:'dot '+FAT_TONI[x.gruppo],text:DOCST[x.gruppo]});
  var c=x.clickup;
  return E('span',{class:'mut',text:'Non verificato'+(c&&!c.verificato&&c.letto_il?' · ultima lettura '+data(c.letto_il):'')});
}
function fat_link(url,n){return E('a',{href:url,target:'_blank',rel:'noopener noreferrer',text:'Apri in ClickUp'+(n?' '+n:'')});}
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
/** Cella "Pagamento" dell'elenco: tag dello stato e, sotto, la data di incasso se pagata. Proforme e annullati: niente. */
function fat_cellaPagamento(x){
  var t=fat_tagPagamento(x.stato_pagamento);
  if(!t)return null;
  var d=x.stato_pagamento==='pagata'&&x.data_pagamento?'il '+fat_giorno(x.data_pagamento):'';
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
    // Un passaggio che non cambia lo stato mostrato non compare.
    var passi=d.storico.filter(function(s){return s.da_gruppo!==s.a_gruppo;});
    // Del documento il DB ha solo numero, data, stato, totale e attività (#84); il cliente (nome, P.IVA, email) è letto da ClickUp e non è salvato; le righe non ci sono.
    var corpo=E('div',{class:'col'},[
      E('div',{class:'row w'},[fat_stato(d),fat_tagPagamento(d.stato_pagamento),tag(bizDoc(d.business),'blu'),tag(fat_nomeOrigine(d.fonte))]),
      kv([['Riferimento',d.ref],['Data',data(d.data_riserva)],['Totale (prima del bollo)',euro2(Number(d.totale))],
        fat_collegata(d.fattura_collegata),nc_collegata(d.nota_credito_collegata),d.note_annullo?['Annullo',sdi_annulloTesto(d.note_annullo)]:null]),
      fat_cliente(d),
      fat_modificaBlocco(d),
      fat_blocco(d),
      sdi_blocco(d),
      sdi_copiaBlocco(d),
      sdi_annullo(d),
      nc_blocco(d),
      E('div',null,[E('div',{class:'cap',text:'Storico stati'}),passi.length?passi.map(function(s){return E('div',{class:'mut',text:data(s.quando)+' · '+(DOCST[s.da_gruppo]||'—')+' → '+(DOCST[s.a_gruppo]||'—')});}):'Nessun passaggio.'])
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

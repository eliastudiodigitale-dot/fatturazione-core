// Contenuti estesi dei widget di Oggi (P7): ogni widget aperto a tutto schermo mostra più dettagli, non lo stesso widget ingrandito.
// Il pannello (apertura, FLIP, focus, Esc, CSV) sta in widget.ts; qui ci sono le viste: Fatturato, Da fare adesso, Ticket (e Andamento), Ticket per stato, Clienti.
// Tutto arriva dall'API e rispetta ambito e permessi del ruolo (senza il permesso importi le parti economiche non esistono). Nessun dato di esempio.
// Regole per chi modifica: niente backtick né "${" (è String.raw); DOM solo con E, T e S2; nessuno style="" (CSP).
export const VISTE_ESPANSE = String.raw`
// ---------------------------------------------------------------- strumenti comuni
function pad2(n){return (n<10?'0':'')+n;}
/** True se la vista P e' ancora quella aperta (le risposte che arrivano dopo la chiusura si scartano). */
function vivo(P){return Boolean(ESP&&ESP.P===P&&!ESP.chiude);}
/** Scheda con titolo (h3), area a destra dell'intestazione (legenda o azioni) e corpo; el.titolo e' l'h3. */
function esCard(titolo,corpo,cls,az){
  var h=E('h3',{text:titolo||''}),el=E('section',{class:'es-card '+(cls||'')},[titolo!=null?E('div',{class:'es-ch'},[h,E('span',{class:'sp'}),az||null]):null,E('div',{class:'es-cb'},corpo)]);
  el.titolo=h;return el;
}
function esSk(){return E('div',{class:'es-sk','aria-hidden':'true'},E('div',{class:'skel sk-b'}));}
function esErrore(riprova){
  return E('div',{class:'wg-err',role:'alert'},[I('allarme','s'),E('span',null,['Non riesco a caricare questi dati · ',E('button',{type:'button',class:'wg-ri',text:'Riprova',on:{click:riprova}})])]);
}
function esSostituisci(box,nodo){box.textContent='';box.appendChild(nodo);}
/**
 * Tabella. col = [{t (titolo), n (numerica), k (chiave: la colonna si ordina), f(riga) -> testo o nodo}]; opz = {ord:{k,dir}, onOrd(k), evid(riga) -> true se evidenziata, cap (didascalia per i lettori di schermo)}.
 * La prima colonna e' l'intestazione di riga (th scope=row).
 */
function esTabella(col,righe,opz){
  opz=opz||{};
  var th=col.map(function(c){
    var ordina=Boolean(opz.onOrd&&c.k),dir=ordina&&opz.ord&&opz.ord.k===c.k?opz.ord.dir:0,a={scope:'col',class:c.n?'n':''};
    if(ordina)a['aria-sort']=dir>0?'ascending':dir<0?'descending':'none';
    return E('th',a,ordina?E('button',{type:'button',class:'es-ord'+(dir?' on':''),on:{click:function(){opz.onOrd(c.k);}}},[c.t,dir?E('span',{class:'es-fr'+(dir>0?' su':'')},I('giu','s')):null]):c.t);
  });
  var tb=E('tbody',null,righe.map(function(r){
    return E('tr',{class:opz.evid&&opz.evid(r)?'sel':''},col.map(function(c,j){return E(j===0?'th':'td',j===0?{scope:'row',class:'es-rh'}:{class:c.n?'n num':''},c.f(r));}));
  }));
  return E('table',{class:'es-tbl'},[opz.cap?E('caption',{class:'sr',text:opz.cap}):null,E('thead',null,E('tr',null,th)),tb]);
}
function esNota(testo){return E('p',{class:'es-nota s13',text:testo});}

// ---------------------------------------------------------------- Fatturato: andamento per mese, tabella mese per mese e fatture del mese scelto
var STATI_FATTURATI='riservato,creato,inviato_sdi,consegnato';
function meseDaParam(par,f){
  var m=/^(\d{4})-(\d{2})$/.exec(par||'');
  if(m){var a=Number(m[1]),n=Number(m[2]);if(n>=1&&n<=12&&a<=f.anno&&a>=f.anno-4)return {a:a,m:n};}
  return {a:f.anno,m:f.mese_corrente};
}
function costruisciFatturato(P){
  var f=S.oggi.r.fatturato,dati=f,nAnni=f.anni.length-1,stima=pref('oggi.fatt.stima','1')!=='0',sel=meseDaParam(P.param,f),tk=0,tkF=0,graficoEl=null;
  var segW=E('span',{class:'seg-w'}),legSlot=E('span',{class:'leg-w'}),grafico=E('div',{class:'es-gr'}),fill=E('div',{class:'es-fill'}),redraw=null,tabBox=E('div'),listaBox=E('div');
  var ck=E('input',{type:'checkbox',class:'sw','aria-label':'Mostra la stima'});ck.checked=stima;
  ck.addEventListener('change',function(){stima=ck.checked;setPref('oggi.fatt.stima',stima?'1':'0');disegnaGrafico();disegnaTabella();});
  function disegnaSeg(){segW.textContent='';segW.appendChild(segPicc([['1','1'],['2','2'],['3','3'],['4','4']],nAnni,cambiaAnni,'Anni di confronto'));}
  disegnaSeg();
  grafico.appendChild(fill);
  P.ctr.appendChild(E('span',{class:'esp-lb s13',text:'Anni a confronto'}));P.ctr.appendChild(segW);
  if(f.stima)P.ctr.appendChild(E('label',{class:'ck esp-sw'},[ck,'Mostra stima']));
  var cLs=esCard('',listaBox,'es-12 sp0');
  P.corpo.appendChild(E('div',{class:'es-g fat'},[esCard('Andamento per mese',grafico,'es-8',legSlot),esCard('Mese per mese',tabBox,'es-4 sp0'),cLs]));

  function righeMesi(){
    var cur=dati.anni.filter(function(a){return a.anno===dati.anno;})[0],prev=dati.anni.filter(function(a){return a.anno===dati.anno-1;})[0],m=dati.mese_corrente;
    return MESI_C.map(function(nome,i){
      var c=i<m?cur.mesi[i]:null,p=prev?prev.mesi[i]:null,corso=i===m-1;
      return {i:i,nome:nome,c:c,p:p,corso:corso,d:(!corso&&i<m&&p>0&&c!=null)?Math.round((c-p)/p*100):null,s:(stima&&dati.stima&&i>=m-1)?dati.stima[i-(m-1)]:null};
    });
  }
  /** Il grafico occupa tutta l'altezza della scheda (che segue la tabella accanto): altezzaFill lo ridisegna quando cambia. */
  function disegnaGrafico(){
    if(!redraw)redraw=altezzaFill(fill,function(h){
      legSlot.textContent='';
      graficoEl=lineeAnni(dati,h,legSlot,{idBase:'fatt-esp',stima:stima,selezionato:sel.a===dati.anno?sel.m-1:-1,onClick:function(i){scegli(dati.anno,i+1);},invito:'Clic per scegliere il mese'});
      return graficoEl;
    },function(){esSostituisci(fill,esErrore(disegnaGrafico));});
    else redraw();
  }
  function disegnaTabella(){
    var fa0=document.activeElement,rif=fa0&&tabBox.contains(fa0)?fa0.getAttribute('data-c'):null;
    var righe=righeMesi(),m=dati.mese_corrente;
    function cella(r,anno,v){
      var su=sel.a===anno&&sel.m===r.i+1,cl='es-sc'+(su?' on':'');
      return E('button',{type:'button',class:cl,'data-c':anno+'-'+r.i,'aria-pressed':su?'true':'false',title:'Fatture di '+MESI_L[r.i].toLowerCase()+' '+anno,on:{click:function(){scegli(anno,r.i+1);}}},v>0?euro(v):'–');
    }
    var col=[
      {t:'Mese',f:function(r){return r.nome;}},
      {t:String(dati.anno),n:1,f:function(r){return r.c==null?'–':cella(r,dati.anno,r.c);}},
      {t:String(dati.anno-1),n:1,f:function(r){return cella(r,dati.anno-1,r.p);}},
      {t:'Var. %',n:1,f:function(r){return r.corso?E('span',{class:'mut',text:'in corso'}):r.d==null?'–':E('span',{class:'dl '+(r.d===0?'':r.d>0?'su':'giu'),text:(r.d>0?'+':'')+r.d+'%'});}}
    ];
    if(stima&&dati.stima)col.push({t:'Stima',n:1,f:function(r){return r.s==null?'–':E('span',{class:'es-stima',text:euro(r.s)});}});
    var di=dati.da_inizio_anno;
    tabBox.textContent='';
    tabBox.appendChild(E('div',{class:'scroll'},esTabella(col,righe,{evid:function(r){return sel.m===r.i+1;},cap:'Fatturato mese per mese, '+dati.anno+' e '+(dati.anno-1)})));
    tabBox.appendChild(E('div',{class:'es-ytd'},[E('span',{class:'mut s13',text:'Da inizio anno'}),E('b',{class:'num',text:euro(di.corrente)}),dlDelta(di.corrente,di.anno_precedente,'alto'),E('span',{class:'mut s13',text:'vs '+euro(di.anno_precedente)})]));
    P.impostaCsv(function(){
      scaricaCsv('fatturato-'+dati.anno+'.csv',['Mese','Fatturato '+dati.anno,'Fatturato '+(dati.anno-1),'Variazione %','Stima'],righeMesi().map(function(r){return [MESI_L[r.i],r.c,r.p,r.d,r.s];}));
    });
    if(rif){var b=$('[data-c="'+rif+'"]',tabBox);if(b)b.focus({preventScroll:true});}
  }
  function scegli(a,m){
    sel={a:a,m:m};P.imposta(a+'-'+pad2(m));
    if(graficoEl&&graficoEl.seleziona)graficoEl.seleziona(a===dati.anno?m-1:-1);
    disegnaTabella();caricaFatture();
  }
  function caricaFatture(){
    var mio=++tkF,da=sel.a+'-'+pad2(sel.m)+'-01',a=sel.a+'-'+pad2(sel.m)+'-'+pad2(new Date(Date.UTC(sel.a,sel.m,0)).getUTCDate());
    cLs.titolo.textContent='Fatture di '+MESI_L[sel.m-1].toLowerCase()+' '+sel.a;
    if(sel.a*12+sel.m>f.anno*12+f.mese_corrente){esSostituisci(listaBox,vuoto('Mese non ancora iniziato','Qui compaiono le fatture quando il mese comincia.','calendario'));return;}
    esSostituisci(listaBox,esSk());
    api('/documenti',{business:bz(),tipo:'fattura',stato:STATI_FATTURATI,da:da,a:a,limite:20,ordine:'recenti'}).then(function(r){
      if(!vivo(P)||mio!==tkF)return;
      if(!r.documenti.length){esSostituisci(listaBox,vuoto('Nessuna fattura in questo mese','','fatture'));return;}
      var col=[
        {t:'Fattura',f:function(x){return E('a',{href:'#/fatture/'+enc(x.ref),text:'Fattura '+x.numero+'/'+x.anno,title:'Apri il documento'});}},
        {t:'Data',f:function(x){return giorno(x.data_riserva);}},
        {t:'Cliente',f:function(x){return x.cliente_nome||'–';}},
        {t:'Origine',f:function(x){return tag(x.fonte);}},
        {t:'Stato',f:function(x){return E('span',{class:'dot '+(x.stato==='consegnato'?'verde':x.stato==='inviato_sdi'?'blu':''),text:DOCST[x.stato]||x.stato});}},
        {t:'Importo',n:1,f:function(x){return euro2(Number(x.totale));}}
      ];
      var piede=E('div',{class:'es-pie s13'},[E('span',{class:'mut',text:r.totale>r.documenti.length?'Prime '+r.documenti.length+' di '+num(r.totale)+' fatture · totale del mese':num(r.totale)+(r.totale===1?' fattura':' fatture')+' · totale'}),E('b',{class:'num',text:euro2(r.somma)}),E('span',{class:'sp'}),
        E('button',{type:'button',class:'btn sm',on:{click:function(){vaiFatture({tipo:'fattura',da:da,a:a});}}},[I('fatture','s'),'Apri in Fatturazione'])]);
      listaBox.textContent='';listaBox.appendChild(E('div',{class:'scroll'},esTabella(col,r.documenti,{cap:'Fatture del mese scelto'})));listaBox.appendChild(piede);
    }).catch(function(){if(vivo(P)&&mio===tkF)esSostituisci(listaBox,esErrore(caricaFatture));});
  }
  function cambiaAnni(n){
    nAnni=Number(n);disegnaSeg();var mio=++tk;
    esSostituisci(fill,esSk());esSostituisci(tabBox,esSk());
    api('/oggi',{business:bz(),giorni:giorniOggi(),anni:String(nAnni)}).then(function(r){
      if(!vivo(P)||mio!==tk)return;
      dati=r.fatturato||dati;disegnaGrafico();disegnaTabella();
    }).catch(function(){if(vivo(P)&&mio===tk)esSostituisci(fill,esErrore(function(){cambiaAnni(nAnni);}));});
  }
  disegnaGrafico();disegnaTabella();caricaFatture();
}
ESPANSI.fatturato={titolo:'Fatturato',report:'report/fatturato',disponibile:function(){return Boolean(S.oggi.r&&S.oggi.r.fatturato);},costruisci:costruisciFatturato};

// ---------------------------------------------------------------- Da fare adesso: tabella completa per gruppo e voce, filtri, selezione e azioni di massa
/**
 * Porta nella coda anche le righe oltre le prime cinque che /oggi manda per ogni voce, dagli endpoint esistenti (50 per voce): /ticket, /attivita, /opportunita, /documenti.
 * Numeri doppi, urgenze mancanti, eventi in sospeso e proforme da fatturare non hanno un elenco equivalente (il server esclude le proforme collegate tramite rif_proforma, /documenti no): restano le righe di /oggi e "Apri vista". Una volta sola per pagina (Q.esteso); un errore lascia le righe che ci sono.
 */
function estendiCoda(Q,D){
  if(Q.esteso)return Q.esteso;
  var D2=Object.assign({},D),F=D.fatturazione,F2=F?Object.assign({},F):null,b=bz(),lav=[];
  function manca(l){return Boolean(l)&&l.n>(l.righe||[]).length;}
  function sost(o,chiave,righe){o[chiave]=Object.assign({},o[chiave],{righe:righe});}
  if(manca(D.sla_scaduti))lav.push(api('/ticket',{business:b,scaduti:'true',ordine:'scadenza',limite:50}).then(function(r){sost(D2,'sla_scaduti',r.ticket);}));
  if(manca(D.sla_a_rischio))lav.push(api('/ticket',{business:b,a_rischio:'true',ordine:'scadenza',limite:50}).then(function(r){sost(D2,'sla_a_rischio',r.ticket);}));
  if(manca(D.ticket_da_prendere))lav.push(api('/ticket',{business:b,stato:'aperto',non_assegnati:'true',ordine:'scadenza',limite:50}).then(function(r){sost(D2,'ticket_da_prendere',r.ticket);}));
  if(manca(D.attivita))lav.push(api('/attivita',{business:b,assegnato:io(),stato:'aperte',limite:50}).then(function(r){
    var fine=Date.parse(fineDomaniRoma())-864e5; // fine di oggi
    sost(D2,'attivita',r.attivita.filter(function(x){return x.scaduta||(x.scadenza&&Date.parse(x.scadenza)<fine);}));
  }));
  if(manca(D.trattative_ferme))lav.push(api('/opportunita',{business:b,ferme_giorni:String(D.trattative_ferme.giorni)}).then(function(r){sost(D2,'trattative_ferme',r.opportunita.slice(0,50));}));
  if(F2){
    if(manca(F.riservati_vecchi))lav.push(api('/documenti',{business:b,stato:'riservato',ordine:'vecchi',limite:50}).then(function(r){
      var lim=Date.now()-F.riservati_vecchi.ore*36e5;
      sost(F2,'riservati_vecchi',r.documenti.filter(function(d){return Date.parse(d.data_riserva)<lim;}));
    }));
    var nt=F.pagamento_non_tracciato;
    if(manca(nt))lav.push(api('/documenti',{business:b,tipo:'fattura',pagamento:'da_pagare,scaduta',da:giorniFa(nt.giorni),ordine:'recenti',limite:50}).then(function(r){sost(F2,'pagamento_non_tracciato',r.documenti);}));
    if(manca(F.pagamenti_scaduti))lav.push(api('/documenti',{business:b,tipo:'fattura',pagamento:'scaduta',ordine:'vecchi',limite:50}).then(function(r){sost(F2,'pagamenti_scaduti',r.documenti);}));
    D2.fatturazione=F2;
  }
  Q.esteso=Promise.all(lav.map(function(p){return p.catch(function(){});})).then(function(){
    var visti={};Q.righe.forEach(function(r){visti[r.k]=1;});
    var nuove=codaOggi(D2).filter(function(r){return !visti[r.k];});
    if(nuove.length){nuove.forEach(function(r){Q.righe.push(r);});ordinaRighe(Q.righe);if(Q.ridisegna)Q.ridisegna();}
    return nuove.length;
  });
  return Q.esteso;
}
function popCome(ancora,x){var p=popover(ancora,E('div',{class:'cd-pop'},[E('b',{text:x.come.titolo}),E('p',{text:x.come.testo})]));p.setAttribute('role','note');}
function costruisciCoda(P){
  var Q=S.oggi.q,D=S.oggi.r.da_risolvere,st={gr:S.oggi.filtro||'',biz:'',miei:false,q:'',sel:{}},caricando=true,tipo=0;
  var chipW=E('span',{class:'esp-chips'}),box=E('div',{class:'es-coda'}),live=E('div',{class:'sr',role:'status','aria-live':'polite'});
  var cerca=E('input',{type:'search',class:'esp-q','aria-label':'Cerca nella coda',placeholder:'Cerca nella coda',on:{input:function(){st.q=cerca.value.trim().toLowerCase();disegna(false);}}});
  P.ctr.appendChild(cerca);P.ctr.appendChild(chipW);
  P.corpo.appendChild(box);P.corpo.appendChild(live);

  function mio(r){return r.tipo==='attivita'||(r.assegnato&&String(r.assegnato).toLowerCase()===String(io()).toLowerCase());}
  function passa(r){
    if(!r.voci.length)return false;
    if(st.gr&&!r.voci.some(function(id){return id===st.gr||gruppoDi(id)===st.gr;}))return false;
    if(st.biz&&r.business!==st.biz)return false;
    if(st.miei&&!mio(r))return false;
    if(st.q&&(r.titolo+' '+r.cliente+' '+(r.ref||'')+' '+(r.business||'')).toLowerCase().indexOf(st.q)<0)return false;
    return true;
  }
  /** La voce sotto cui compare la riga: quella scelta nel filtro, altrimenti la piu' grave (la riga compare una volta sola, le altre voci sono etichette). */
  function primaria(r){
    if(st.gr&&Q.voci[st.gr]&&r.voci.indexOf(st.gr)>=0)return st.gr;
    return r.voci.slice().sort(function(a,b){return GRAV[Q.voci[a].tono]-GRAV[Q.voci[b].tono];})[0];
  }
  function sezioni(){
    var per={},out=[];
    Q.righe.forEach(function(r){if(!passa(r))return;var v=primaria(r);(per[v]=per[v]||[]).push(r);});
    Q.gruppi.forEach(function(g){
      g.voci.slice().sort(function(a,b){return GRAV[a.tono]-GRAV[b.tono]||b.n-a.n;}).forEach(function(v){if(per[v.id])out.push({g:g,v:v,righe:per[v.id]});});
    });
    return out;
  }
  function azId(r,id){return azioniRiga(r).filter(function(x){return x.id===id;})[0];}
  function disegnaChip(){
    chipW.textContent='';
    var og=Q.gruppi.map(function(g){return [g.id,g.nome];});
    if(st.gr&&Q.voci[st.gr])og.push([st.gr,Q.gr[gruppoDi(st.gr)].corto+' › '+Q.voci[st.gr].chip]);
    chipW.appendChild(fchip('Gruppo',og,st.gr,function(v){st.gr=v;disegnaChip();disegna(false);}));
    var bs=[];Q.righe.forEach(function(r){if(r.business&&bs.indexOf(r.business)<0)bs.push(r.business);});bs.sort();
    if(!S.business&&bs.length>1)chipW.appendChild(fchip('Attività',bs.map(function(x){return [x,x];}),st.biz,function(v){st.biz=v;disegnaChip();disegna(false);}));
    chipW.appendChild(E('button',{type:'button',class:'fchip'+(st.miei?' on':''),'aria-pressed':st.miei?'true':'false',text:'Solo i miei',on:{click:function(){st.miei=!st.miei;disegnaChip();disegna(false);}}}));
  }
  function barra(visibili){
    var chiavi=Object.keys(st.sel).filter(function(k){return st.sel[k];});
    if(!chiavi.length)return null;
    var righe=Q.righe.filter(function(r){return st.sel[r.k]&&visibili[r.k];});
    var prendi=righe.filter(function(r){return azId(r,'assegna');}),fatte=righe.filter(function(r){return azId(r,'fatta');});
    var bt=[E('b',{class:'num',text:righe.length+(righe.length===1?' selezionato':' selezionati')})];
    if(prendi.length)bt.push(E('button',{type:'button',class:'btn sm pri',on:{click:function(){
      Q.lotto(prendi.map(function(r){return {r:r,a:azId(r,'assegna')};}),prendi.length===1?'Ticket assegnato a te':prendi.length+' ticket assegnati a te');st.sel={};disegna(true);
    }}},'Prendi ('+prendi.length+')'));
    if(fatte.length)bt.push(E('button',{type:'button',class:'btn sm pri',on:{click:function(){
      Q.lotto(fatte.map(function(r){return {r:r,a:azId(r,'fatta')};}),fatte.length===1?'Attività segnata come fatta':fatte.length+' attività segnate come fatte');st.sel={};disegna(true);
    }}},'Segna fatte ('+fatte.length+')'));
    bt.push(E('button',{type:'button',class:'btn sm ghost',on:{click:function(){st.sel={};disegna(true);}}},'Deseleziona'));
    return E('div',{class:'es-bulk',role:'region','aria-label':'Azioni sulla selezione'},bt);
  }
  function rigaTr(r){
    var az=azioniRiga(r),mut=az.filter(function(x){return x.fai;}),altri=az.filter(function(x){return !x.fai;}),apri=altri.filter(function(x){return x.id!=='cliente';})[0],cli=altri.filter(function(x){return x.id==='cliente';})[0];
    var altre=r.voci.slice().filter(function(id){return id!==primariaDi[r.k];}).map(function(id){return Q.voci[id].chip;});
    var ck=mut.length?E('input',{type:'checkbox','aria-label':'Seleziona: '+r.titolo,on:{change:function(ev){if(ev.target.checked)st.sel[r.k]=true;else delete st.sel[r.k];disegna(true);}}}):null;
    if(ck&&st.sel[r.k])ck.checked=true;
    var btns=mut.slice(0,2).map(function(a){return E('button',{type:'button','data-az':a.id,class:'btn sm',title:a.testo,'aria-label':a.testo+': '+r.titolo,on:{click:function(){Q.esegui(r,a,false);}}},a.breve);});
    if(apri)btns.push(E('button',{type:'button','data-az':apri.id,'data-pop':apri.come?'1':null,class:'btn sm ghost',title:apri.testo,'aria-label':apri.testo+': '+r.titolo,on:{click:function(ev){if(apri.come)popCome(ev.currentTarget,apri);else apri.apri();}}},apri.breve));
    if(cli)btns.push(E('button',{type:'button','data-az':'cliente',class:'btn sm ghost',title:cli.testo,'aria-label':cli.testo+': '+r.titolo,on:{click:function(){cli.apri();}}},cli.breve));
    var titolo=E(r.vai?'button':'span',{type:r.vai?'button':null,class:'es-lnk'+(r.vai?'':' piatto'),title:r.titolo,on:r.vai?{click:r.vai}:{}},r.titolo);
    return E('tr',{class:'es-r','data-k':r.k},[
      E('td',{class:'ck'},ck),
      E('th',{scope:'row',class:'es-rh es-el'},E('span',{class:'es-eli'},[E('span',{class:'cd-i g'+r.grav},I(r.icona,'s')),E('span',{class:'es-elt'},[titolo,altre.length?E('span',{class:'es-altre s13',text:'anche: '+altre.join(', ')}):null])])),
      E('td',{class:'es-cl',text:r.cliente||'–'}),
      S.business?null:E('td',null,r.business?E('span',{class:'es-bz'},[puntoBiz(r.business),r.business]):'–'),
      E('td',null,r.scad?E('span',{class:'cd-d '+(r.scadTono||''),text:r.scad}):'–'),
      E('td',{class:'es-az'},E('div',{class:'es-azi'},btns))
    ]);
  }
  var primariaDi={};
  function disegna(conFuoco){
    var fa0=document.activeElement,k0=null,i0=0,c0=null;
    if(conFuoco&&fa0&&box.contains(fa0)){var tr=fa0.closest('tr');if(tr){k0=tr.getAttribute('data-k');i0=$$('tr.es-r',box).indexOf(tr);c0=fa0.getAttribute('data-az');}}
    var sez=sezioni(),visibili={},nTot=0;
    primariaDi={};
    sez.forEach(function(s){s.righe.forEach(function(r){visibili[r.k]=1;primariaDi[r.k]=s.v.id;nTot++;});});
    Object.keys(st.sel).forEach(function(k){if(!visibili[k])delete st.sel[k];});
    box.textContent='';
    var filtri=Boolean(st.gr||st.biz||st.miei||st.q);
    var b=barra(visibili);if(b)box.appendChild(b);
    if(!sez.length){
      var tot=Q.righe.filter(function(r){return r.voci.length;}).length;
      box.appendChild(caricando&&!tot?esSk():filtri&&tot?E('div',null,[vuoto('Nessun elemento con questi filtri','','filtri'),E('div',{class:'more'},E('button',{type:'button',class:'btn sm',on:{click:function(){st.gr=st.biz='';st.miei=false;st.q='';cerca.value='';disegnaChip();disegna(false);}}},'Togli i filtri'))]):vuoto('Niente da fare adesso','Nessuna scadenza, ticket o documento in sospeso.','ok'));
    }else{
      var tutti=sez.reduce(function(a,s){return a.concat(s.righe);},[]);
      var sa=E('input',{type:'checkbox','aria-label':'Seleziona tutti gli elementi visibili'});
      var selezionabili=tutti.filter(function(r){return azioniRiga(r).some(function(x){return x.fai;});});
      sa.checked=selezionabili.length>0&&selezionabili.every(function(r){return st.sel[r.k];});
      sa.disabled=!selezionabili.length;
      sa.addEventListener('change',function(){selezionabili.forEach(function(r){if(sa.checked)st.sel[r.k]=true;else delete st.sel[r.k];});disegna(true);});
      var ncol=S.business?5:6;
      var tab=E('table',{class:'es-tbl es-ct'},[
        E('caption',{class:'sr',text:'Da fare adesso, per gruppo e voce'}),
        E('thead',null,E('tr',null,[E('th',{scope:'col',class:'ck'},sa),E('th',{scope:'col',text:'Elemento'}),E('th',{scope:'col',text:'Cliente'}),S.business?null:E('th',{scope:'col',text:'Attività'}),E('th',{scope:'col',text:'Scadenza'}),E('th',{scope:'col',class:'es-az'},E('span',{class:'sr',text:'Azioni'}))])),
        sez.map(function(s){
          var v=s.v,caricate=Q.righe.filter(function(r){return r.voci.indexOf(v.id)>=0;}).length;
          return E('tbody',{class:'es-sec'},[
            E('tr',{class:'es-sh'},E('th',{colspan:ncol,scope:'rowgroup'},E('div',{class:'es-shi'},[
              E('span',{class:'es-dot '+v.tono}),E('span',{class:'cap',text:s.g.nome}),E('b',{text:v.titolo}),E('span',{class:'es-n num',text:num(v.n)}),
              !filtri&&caricate<v.n?E('span',{class:'s13 mut',text:'· mostrate '+num(caricate)+(v.vai?', le altre in "Apri vista"':'')}):null,
              E('span',{class:'sp'}),
              v.vai?E('button',{type:'button',class:'btn sm ghost',on:{click:v.vai}},['Apri vista',I('destra','s')]):null
            ]))),
            s.righe.map(rigaTr)
          ]);
        })
      ]);
      box.appendChild(E('div',{class:'scroll'},tab));
    }
    live.textContent=nTot+(nTot===1?' elemento':' elementi');
    if(caricando)box.setAttribute('aria-busy','true');else box.removeAttribute('aria-busy');
    if(conFuoco&&k0!==null){
      var rs=$$('tr.es-r',box),r1=$('tr.es-r[data-k="'+k0+'"]',box)||rs[Math.min(i0,rs.length-1)],t=null;
      if(r1){t=(c0&&$('[data-az="'+c0+'"]',r1))||$('button,input',r1);}
      (t||ESP.h2).focus({preventScroll:true});
    }
    P.impostaCsv(function(){
      var righe=[];
      sezioni().forEach(function(s){s.righe.forEach(function(r){righe.push([s.g.nome,s.v.titolo,r.titolo,r.cliente||'',r.business||'',r.scad||'']);});});
      scaricaCsv('da-fare-adesso-'+giorniFa(0)+'.csv',['Gruppo','Voce','Elemento','Cliente','Attività','Scadenza'],righe);
    });
  }
  // le azioni (qui o dalla pagina) cambiano le righe: il pannello si ridisegna una volta per fotogramma, tenendo il fuoco
  var rid=0;
  Q.cambiato=function(){if(!vivo(P)||rid)return;rid=requestAnimationFrame(function(){rid=0;if(vivo(P))disegna(true);});};
  P.alChiudere.push(function(){Q.cambiato=null;if(rid)cancelAnimationFrame(rid);});
  disegnaChip();disegna(false);
  estendiCoda(Q,D).then(function(){caricando=false;if(vivo(P)){disegnaChip();disegna(false);}});
}
ESPANSI.coda={titolo:'Da fare adesso',disponibile:function(){return Boolean(S.oggi.q&&S.oggi.r);},costruisci:costruisciCoda};

// ---------------------------------------------------------------- Ticket: periodo, andamento, confronto con il periodo precedente e tabella per assegnatario
/** Tutti i ticket che rispondono ai filtri p, a pagine da 200 fino a max: {righe, totale, completo}. */
function tuttiTicket(p,max){
  return api('/ticket',Object.assign({limite:200,offset:0},p)).then(function(r){
    var richieste=[];
    for(var o=200;o<Math.min(r.totale,max);o+=200)richieste.push(api('/ticket',Object.assign({},p,{limite:200,offset:o})));
    return Promise.all(richieste).then(function(pp){
      var righe=r.ticket.slice();pp.forEach(function(x){righe=righe.concat(x.ticket);});
      return {righe:righe,totale:r.totale,completo:righe.length>=r.totale};
    });
  });
}
function mediana(v){if(!v.length)return null;v=v.slice().sort(function(a,b){return a-b;});var m=Math.floor(v.length/2);return v.length%2?v[m]:(v[m-1]+v[m])/2;}
/** Per assegnatario, dai ticket del periodo e da quelli aperti ora (l'API dei KPI da' solo gli arrivati per assegnatario): aperti, arrivati, risolti tra gli arrivati, mediana prima risposta e SLA risposta. */
function perAssegnato(arrivati,aperti){
  var m=Object.create(null),adesso=Date.now();
  function r(k){return m[k]||(m[k]={nome:k,aperti:0,arrivati:0,risolti:0,tempi:[],valutati:0,rispettati:0});}
  aperti.forEach(function(t){r(t.assegnato_a||'').aperti++;});
  arrivati.forEach(function(t){
    var x=r(t.assegnato_a||'');x.arrivati++;
    if(t.risolto_il)x.risolti++;
    if(t.prima_risposta_il)x.tempi.push((Date.parse(t.prima_risposta_il)-Date.parse(t.aperto_il))/36e5);
    if(t.scade_prima_risposta&&(t.prima_risposta_il||Date.parse(t.scade_prima_risposta)<adesso)){
      x.valutati++;
      if(t.prima_risposta_il&&Date.parse(t.prima_risposta_il)<=Date.parse(t.scade_prima_risposta))x.rispettati++;
    }
  });
  return Object.keys(m).map(function(k){var x=m[k];x.mediana=mediana(x.tempi);x.sla=x.valutati?Math.round(x.rispettati/x.valutati*1000)/10:null;return x;})
    .sort(function(a,b){return b.aperti-a.aperti||b.arrivati-a.arrivati||String(a.nome).localeCompare(String(b.nome));});
}
function costruisciTicketEsp(P){
  var g=pref('oggi.esp.giorni','');if(['7','30','90','365'].indexOf(g)<0)g=giorniOggi();
  var segW=E('span',{class:'seg-w'}),leg=E('span',{class:'leg-w'}),kp=E('div',{class:'es-kpis'}),gr=E('div',{class:'es-gr'}),tb=E('div'),tk=0;
  P.ctr.appendChild(segW);
  P.corpo.appendChild(E('div',{class:'es-col'},[kp,esCard('Arrivati e risolti',gr,'',leg),esCard('Per assegnatario',tb,'sp0')]));
  function disegnaSeg(){segW.textContent='';segW.appendChild(segPicc([['7','7 g'],['30','30 g'],['90','90 g'],['365','12 mesi']],g,function(v){g=v;setPref('oggi.esp.giorni',v);aggiorna();},'Periodo'));}
  function aggiorna(){
    var mio=++tk,n=Number(g),gran=n>180?'mese':n>45?'settimana':'giorno',b=bz();
    disegnaSeg();
    esSostituisci(kp,esSk());esSostituisci(gr,esSk());esSostituisci(tb,esSk());P.impostaCsv(null);
    Promise.all([
      api('/kpi/panoramica',{business:b,granularita:gran,da:giorniFa(n),a:giorniFa(0)}),
      api('/kpi/panoramica',{business:b,granularita:gran,da:giorniFa(2*n),a:giorniFa(n+1)}),
      tuttiTicket({business:b,da:giorniFa(n),a:giorniFa(0),ordine:'recenti'},1000),
      tuttiTicket({business:b,stato:APERTI,ordine:'vecchi'},1000)
    ]).then(function(r){
      if(!vivo(P)||mio!==tk)return;
      var d=r[0],t=d.ticket,tp=r[1].ticket,serie=d.serie||[],ser=function(c){return serie.map(function(x){return x[c]||0;});};
      kp.textContent='';
      [kpiCard({titolo:'Ticket arrivati',icona:'ticket',tono:'acc',valoreNum:t.arrivati,cur:t.arrivati,prev:tp.arrivati,migliore:'basso',spark:ser('ticket_arrivati')}),
       kpiCard({titolo:'Ticket risolti',icona:'ok',tono:'grn',valoreNum:t.risolti,cur:t.risolti,prev:tp.risolti,migliore:'alto',spark:ser('ticket_risolti'),coloreSpark:'var(--grn)'}),
       kpiCard({titolo:'SLA prima risposta',icona:'orologio',valore:pc(t.sla_risposta_pct),cur:t.sla_risposta_pct,prev:tp.sla_risposta_pct,migliore:'alto',sotto:'sui ticket con SLA'}),
       kpiCard({titolo:'Prima risposta',icona:'veloce',valore:ore(t.prima_risposta_mediana_ore),cur:t.prima_risposta_mediana_ore,prev:tp.prima_risposta_mediana_ore,migliore:'basso',sotto:'mediana'}),
       kpiCard({titolo:'Tempo di risoluzione',icona:'clessidra',valore:ore(t.risoluzione_media_ore),cur:t.risoluzione_media_ore,prev:tp.risoluzione_media_ore,migliore:'basso',sotto:'media'}),
       kpiCard({titolo:'Aperti ora',icona:'ticket',valoreNum:t.backlog,sotto:t.backlog_urgenti?num(t.backlog_urgenti)+' urgenti o alti':'nessuno urgente'})
      ].forEach(function(c){kp.appendChild(c);});
      gr.textContent='';leg.textContent='';
      gr.appendChild(lineChart({serie:[{chiave:'ticket_arrivati',nome:'Arrivati',classe:'ch1',area:true,valori:serie.map(function(p){return p.ticket_arrivati||0;})},{chiave:'ticket_risolti',nome:'Risolti',classe:'ch2',valori:serie.map(function(p){return p.ticket_risolti||0;})}],
        x:serie.map(function(p){return etichettaPeriodo(p.periodo);}),titoli:serie.map(function(p){return titoloPeriodo(p.periodo);}),fmt:num,fmtTip:num,altezza:260,idBase:'esp-tk',titolo:'Ticket arrivati e risolti',legendaIn:leg}));
      var righe=perAssegnato(r[2].righe,r[3].righe);
      var col=[
        {t:'Assegnato a',f:function(x){return E('span',{class:'cm'},[av(x.nome||''),E('b',{text:x.nome||'Non assegnato'})]);}},
        {t:'Aperti ora',n:1,f:function(x){return num(x.aperti);}},
        {t:'Arrivati',n:1,f:function(x){return num(x.arrivati);}},
        {t:'Risolti',n:1,f:function(x){return num(x.risolti);}},
        {t:'Prima risposta',n:1,f:function(x){return x.mediana==null?'–':ore(x.mediana);}},
        {t:'SLA risposta',n:1,f:function(x){return x.sla==null?'–':E('span',{class:'es-pct '+tonoPct(x.sla),text:x.sla+'%'});}}
      ];
      tb.textContent='';
      tb.appendChild(righe.length?E('div',{class:'scroll'},esTabella(col,righe,{cap:'Ticket per assegnatario'})):vuoto('Nessun ticket nel periodo','','ticket'));
      var parziale=!r[2].completo||!r[3].completo;
      tb.appendChild(esNota((parziale?'Calcolato sui ticket più recenti (massimo 1.000 per elenco). ':'')+'Arrivati e risolti: ticket arrivati nel periodo; risolti sono quelli già chiusi tra questi. Prima risposta: mediana. Aperti ora: ticket non risolti oggi.'));
      P.impostaCsv(function(){
        scaricaCsv('ticket-per-assegnatario-'+g+'g.csv',['Assegnato a','Aperti ora','Arrivati','Risolti','Prima risposta (ore, mediana)','SLA risposta %'],righe.map(function(x){return [x.nome||'Non assegnato',x.aperti,x.arrivati,x.risolti,x.mediana==null?null:Math.round(x.mediana*10)/10,x.sla];}));
      });
    }).catch(function(){if(vivo(P)&&mio===tk){esSostituisci(kp,esErrore(aggiorna));gr.textContent='';tb.textContent='';}});
  }
  aggiorna();
}
ESPANSI.ticket={titolo:'Ticket',report:'report/ticket',disponibile:function(){return Boolean(S.oggi.r);},costruisci:costruisciTicketEsp};
ESPANSI.andamento={titolo:'Andamento ticket',report:'report/ticket',disponibile:function(){return Boolean(S.oggi.r);},costruisci:costruisciTicketEsp};

// ---------------------------------------------------------------- Ticket per stato: ciambella, priorita' e categoria, elenco dei ticket del segmento scelto
function costruisciStati(P){
  var t=S.oggi.r.ticket,Q=S.oggi.q,g=pref('oggi.esp.giorni','');if(['7','30','90','365'].indexOf(g)<0)g=giorniOggi();
  var segW=E('span',{class:'seg-w'}),barre=E('div'),fl={tipo:'aperti',v:''},tk=0,tkL=0,righeLista=[];
  var lista=E('div'),cDon=esCard('Per stato',donut({voci:t.per_stato,centro:'ticket',mappa:ST,invito:'Clic per filtrare l’elenco',onClick:function(r){scegli({tipo:'stato',v:r.voce});}}),'es-4'),cPr=esCard('Per priorità',barre,'es-4'),cCat=esCard('Per categoria',E('div'),'es-4');
  var apriTk=E('button',{type:'button',class:'btn sm',title:'Apri la pagina Ticket con questo filtro',on:{click:function(){apriInTicket();}}},[I('ticket','s'),'Apri in Ticket']),cLs=esCard('',lista,'es-12 sp0',apriTk);
  P.ctr.appendChild(E('span',{class:'esp-lb s13',text:'Priorità e categoria: arrivati negli ultimi'}));P.ctr.appendChild(segW);
  P.corpo.appendChild(E('div',{class:'es-g'},[cDon,cPr,cCat,cLs]));
  function disegnaSeg(){segW.textContent='';segW.appendChild(segPicc([['7','7 g'],['30','30 g'],['90','90 g'],['365','12 mesi']],g,function(v){g=v;setPref('oggi.esp.giorni',v);caricaBarre();},'Periodo di priorità e categoria'));}
  function barreFiltro(righe,mappa,tipo){
    if(!righe||!righe.length)return vuoto('Nessun dato nel periodo','','report');
    var max=Math.max.apply(null,righe.map(function(r){return r.n;}))||1;
    return E('div',null,righe.map(function(r){
      var i=E('i'),su=fl.tipo===tipo&&fl.v===r.voce;i.style.width=Math.round(r.n/max*100)+'%';
      return E('button',{type:'button',class:'hb hbb'+(su?' on':''),'aria-pressed':su?'true':'false',title:'Mostra i ticket: '+(mappa[r.voce]||r.voce),on:{click:function(){scegli({tipo:tipo,v:r.voce});}}},[E('span',{text:mappa[r.voce]||r.voce}),E('span',{class:'b'},i),E('span',{class:'n',text:num(r.n)})]);
    }));
  }
  var dist=null;
  function disegnaBarre(){
    if(!dist)return;
    var ordine=['urgente','alta','normale','bassa'],pr=(dist.per_priorita||[]).slice().sort(function(a,b){return ordine.indexOf(a.voce)-ordine.indexOf(b.voce);});
    esSostituisci(barre,barreFiltro(pr,PR,'priorita'));
  }
  function caricaBarre(){
    var mio=++tk,n=Number(g);disegnaSeg();
    esSostituisci(barre,esSk());esSostituisci(cCat.lastChild,esSk());
    api('/kpi/panoramica',{business:bz(),granularita:'mese',da:giorniFa(n),a:giorniFa(0)}).then(function(r){
      if(!vivo(P)||mio!==tk)return;
      dist=r.distribuzioni;disegnaBarre();esSostituisci(cCat.lastChild,barreOr(dist.per_categoria));
    }).catch(function(){if(vivo(P)&&mio===tk){esSostituisci(barre,esErrore(caricaBarre));cCat.lastChild.textContent='';}});
  }
  function etichetta(){return fl.tipo==='stato'?'Ticket: '+(ST[fl.v]||fl.v).toLowerCase():fl.tipo==='priorita'?'Ticket con priorità '+(PR[fl.v]||fl.v).toLowerCase()+', aperti':'Ticket aperti';}
  function scegli(nuovo){
    fl=fl.tipo===nuovo.tipo&&fl.v===nuovo.v?{tipo:'aperti',v:''}:nuovo;
    disegnaBarre();caricaLista();
  }
  /** Porta in Ticket lo stesso filtro dell'elenco: uno stato (nell'hash), una priorità o tutti gli aperti. */
  function apriInTicket(){
    S.t.vista='tutti';
    if(fl.tipo==='priorita'){S.t.prio=fl.v;S.t.stato='';vai(conQuery('ticket',{stato:APERTI}));}
    else vai(conQuery('ticket',{stato:fl.tipo==='stato'?fl.v:APERTI}));
  }
  function assegnatoDi(x){var k='T'+x.ref,r=Q.righe.filter(function(y){return y.k===k;})[0];return r?r.assegnato:(x.assegnato_a||'');}
  function disegnaLista(){
    var fa0=document.activeElement,rif=fa0&&lista.contains(fa0)?fa0.getAttribute('data-r'):null;
    lista.textContent='';
    if(!righeLista.length){lista.appendChild(vuoto('Nessun ticket','Non ce ne sono con questo filtro.','ticket'));return;}
    var col=[
      {t:'Ticket',f:function(x){return E('span',{class:'es-eli'},[E('span',{class:'es-elt'},[E('button',{type:'button',class:'es-lnk',title:x.oggetto,on:{click:function(){rigaTicket(x,3).vai();}}},x.oggetto),E('span',{class:'es-altre s13',text:x.ref+(x.business&&!S.business?' · '+x.business:'')})])]);}},
      {t:'Cliente',f:function(x){return x.cliente_nome||x.cliente_email||'–';}},
      {t:'Stato',f:function(x){return stDot(x.stato);}},
      {t:'Priorità',f:function(x){return prio(x.priorita);}},
      {t:'Assegnato a',f:function(x){var a=assegnatoDi(x);return a?E('span',{class:'cm'},[av(a),a]):E('span',{class:'mut',text:'Non assegnato'});}},
      {t:'SLA',f:function(x){var s=statoSla(x);return s?E('span',{class:'cd-d '+(s.tono||''),text:s.corto}):'–';}},
      {t:'Azioni',f:function(x){
        var a=assegnatoDi(x),chiuso=x.stato==='risolto'||x.stato==='chiuso';
        if(!puo('ticketScrive')||chiuso||String(a).toLowerCase()===String(io()).toLowerCase())return '';
        return E('button',{type:'button','data-r':x.ref,class:'btn sm',title:'Assegna a me','aria-label':'Prendi: '+x.oggetto,on:{click:function(){
          var r=Q.ticketRiga(x),az=azioniRiga(r).filter(function(y){return y.id==='assegna';})[0];
          if(az)Q.esegui(r,az,false);
        }}},'Prendi');
      }}
    ];
    lista.appendChild(E('div',{class:'scroll'},esTabella(col,righeLista,{cap:'Elenco dei ticket del segmento scelto'})));
    if(rif){var b=$('[data-r="'+rif+'"]',lista);(b||ESP.h2).focus({preventScroll:true});}
  }
  function caricaLista(){
    var mio=++tkL,p={business:bz(),limite:25};
    if(fl.tipo==='stato'){p.stato=fl.v;p.ordine=fl.v==='risolto'||fl.v==='chiuso'?'recenti':'scadenza';}
    else if(fl.tipo==='priorita'){p.priorita=fl.v;p.stato=APERTI;p.ordine='scadenza';}
    else{p.stato=APERTI;p.ordine='scadenza';}
    cLs.titolo.textContent=etichetta();
    esSostituisci(lista,esSk());
    api('/ticket',p).then(function(r){
      if(!vivo(P)||mio!==tkL)return;
      righeLista=r.ticket;disegnaLista();
      cLs.titolo.textContent=etichetta()+(r.totale>r.ticket.length?' · primi '+r.ticket.length+' di '+num(r.totale):' · '+num(r.totale));
      P.impostaCsv(function(){
        scaricaCsv('ticket-'+fl.tipo+(fl.v?'-'+fl.v:'')+'.csv',['Rif','Oggetto','Cliente','Stato','Priorità','Assegnato a','Attività'],righeLista.map(function(x){return [x.ref,x.oggetto,x.cliente_nome||x.cliente_email||'',ST[x.stato]||x.stato,PR[x.priorita]||x.priorita,assegnatoDi(x),x.business||''];}));
      });
    }).catch(function(){if(vivo(P)&&mio===tkL)esSostituisci(lista,esErrore(caricaLista));});
  }
  Q.cambiato=function(){if(vivo(P)&&righeLista.length)disegnaLista();};
  P.alChiudere.push(function(){Q.cambiato=null;});
  caricaBarre();caricaLista();
}
ESPANSI.stati={titolo:'Ticket per stato',report:'report/ticket',disponibile:function(){return Boolean(S.oggi.r&&S.oggi.q);},costruisci:costruisciStati};

// ---------------------------------------------------------------- Clienti e confronto tra attivita'
function costruisciClienti(P){
  var r0=S.oggi.r,cl=r0.clienti,soldi=Boolean(S.me&&S.me.soldi),per='anno',tk=0,tkK=0,righe=[],ord={k:soldi?'fatturato':'clienti',dir:-1};
  var segW=E('span',{class:'seg-w'}),kp=E('div',{class:'es-kpis es-k4'}),tb=E('div');
  P.ctr.appendChild(segW);
  P.corpo.appendChild(E('div',{class:'es-col'},[kp,esCard('Confronto tra attività',tb,'sp0')]));
  function finestra(){
    var oggi0=new Date(),a=giorniFa(0);
    return per==='anno'?{da:oggi0.getFullYear()+'-01-01',a:a}:{da:giorniFa(per==='90'?90:365),a:a};
  }
  function disegnaSeg(){segW.textContent='';segW.appendChild(segPicc([['anno','Da inizio anno'],['90','90 g'],['365','12 mesi']],per,function(v){per=v;caricaTabella();},'Periodo del confronto'));}
  /** KPI clienti con il minigrafico dei nuovi clienti nel periodo di Oggi (/kpi/serie). */
  function caricaKpi(){
    var mio=++tkK;
    function disegnaKpi(serie){
      kp.textContent='';
      [kpiCard({titolo:'In anagrafica',icona:'crm',tono:'acc',valoreNum:cl.totali,sotto:'clienti'}),
       kpiCard({titolo:'Nuovi, ultimi '+cl.giorni+' giorni',icona:'su',tono:'grn',valoreNum:cl.nuovi_30g,cur:cl.nuovi_30g,prev:cl.nuovi_30g_precedenti,migliore:'alto',spark:serie,coloreSpark:'var(--grn)'}),
       kpiCard({titolo:'Con ticket aperti',icona:'ticket',valoreNum:cl.con_ticket_aperti,sotto:'clienti'}),
       cl.attivi_12m!=null?kpiCard({titolo:'Attivi negli ultimi 12 mesi',icona:'ok',valoreNum:cl.attivi_12m,sotto:'con almeno una fattura'}):null
      ].forEach(function(c){if(c)kp.appendChild(c);});
    }
    disegnaKpi(null);
    api('/kpi/serie',{business:bz(),da:giorniFa(cl.giorni),a:giorniFa(0),granularita:'giorno'}).then(function(r){
      if(!vivo(P)||mio!==tkK)return;
      disegnaKpi((r.serie||[]).map(function(x){return x.nuovi_clienti||0;}));
    }).catch(function(){});
  }
  function ordinate(){
    var k=ord.k;
    return righe.slice().sort(function(a,b){
      var x=a[k],y=b[k];
      if(k==='business')return ord.dir*String(x).localeCompare(String(y));
      x=x==null?-Infinity:x;y=y==null?-Infinity:y;
      return ord.dir*(x-y)||String(a.business).localeCompare(String(b.business));
    });
  }
  function vaiAttivita(b){chiudiEspansoSubito();history.replaceState(null,'','#/oggi');impostaBusiness(b);}
  function colonne(){
    var c=[
      {t:'Attività',k:'business',f:function(x){return E('button',{type:'button',class:'es-lnk',title:'Mostra solo questa attività',on:{click:function(){vaiAttivita(x.business);}}},[puntoBiz(x.business),x.business]);}},
      {t:'Clienti',n:1,k:'clienti',f:function(x){return num(x.clienti);}},
      {t:'Ticket aperti',n:1,k:'backlog',f:function(x){return num(x.backlog);}},
      {t:'SLA scaduti',n:1,k:'sla_scaduti',f:function(x){return x.sla_scaduti?tag(String(x.sla_scaduti),'rosso'):'0';}},
      {t:'Arrivati',n:1,k:'arrivati',f:function(x){return num(x.arrivati);}},
      {t:'Risolti',n:1,k:'risolti',f:function(x){return num(x.risolti);}},
      {t:'Prima risposta',n:1,k:'prima_risposta_media_ore',f:function(x){return ore(x.prima_risposta_media_ore);}}
    ];
    if(soldi){c.push({t:'Fatture',n:1,k:'fatture',f:function(x){return num(x.fatture);}});c.push({t:'Fatturato',n:1,k:'fatturato',f:function(x){return euro(x.fatturato);}});}
    return c;
  }
  function disegnaTabella(){
    var fa0=document.activeElement,rif=fa0&&tb.contains(fa0)&&fa0.classList.contains('es-ord')?fa0.textContent:null;
    tb.textContent='';
    if(!righe.length){tb.appendChild(vuoto('Nessun dato','Compariranno quando i dati arrivano dalle integrazioni.','report'));return;}
    var col=colonne();
    tb.appendChild(E('div',{class:'scroll'},esTabella(col,ordinate(),{ord:ord,onOrd:function(k){ord=ord.k===k?{k:k,dir:-ord.dir}:{k:k,dir:k==='business'?1:-1};disegnaTabella();},cap:'Confronto tra attività'})));
    tb.appendChild(esNota('Ticket aperti e SLA scaduti: situazione di adesso. Arrivati, risolti, prima risposta (media) e fatturato: nel periodo scelto. Clic su un titolo per ordinare, su un’attività per vedere solo quella.'));
    if(rif){var b=$$('.es-ord',tb).filter(function(x){return x.textContent===rif;})[0];if(b)b.focus({preventScroll:true});}
    P.impostaCsv(function(){
      var c=colonne();
      scaricaCsv('confronto-attivita-'+giorniFa(0)+'.csv',c.map(function(x){return x.t;}),ordinate().map(function(x){return c.map(function(y){return x[y.k];});}));
    });
  }
  function caricaTabella(){
    var mio=++tk,w=finestra();disegnaSeg();esSostituisci(tb,esSk());P.impostaCsv(null);
    api('/kpi/business',{business:bz(),da:w.da,a:w.a}).then(function(r){
      if(!vivo(P)||mio!==tk)return;
      righe=r.per_business||[];disegnaTabella();
    }).catch(function(){if(vivo(P)&&mio===tk)esSostituisci(tb,esErrore(caricaTabella));});
  }
  caricaKpi();caricaTabella();
}
ESPANSI.clienti={titolo:'Clienti e attività',report:'report/clienti',disponibile:function(){return Boolean(S.oggi.r);},costruisci:costruisciClienti};
`;

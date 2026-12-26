// Guscio comune dei widget della home Oggi (#52, #53): stessa intestazione (titolo, sottotitolo, controlli, "espandi", menu "..."), stesso corpo, stessa interazione.
// Qui c'e' anche il pannello di espansione (#53, P7): il widget aperto a tutto schermo in sovrimpressione, con link diretto #/oggi/w/<widget>[/<parametro>],
// animazione FLIP dal widget, focus intrappolato, Esc con priorita' e CSV generato sul client. I contenuti dei pannelli stanno in espansi.ts.
// Regole per chi modifica: niente backtick né "${" (è String.raw); DOM solo con E, T e S2; nessuno style="" (CSP).
export const WIDGET = String.raw`
/**
 * Guscio di un widget. opz = {nome, titolo, sotto?, controlli?:[nodi], titoloNascosto? (il titolo resta solo per i lettori di schermo), corpo?:nodo|[nodi], classe?, onEspandi?, report?:'rotta' (voce "Apri in Report"),
 *   csv?:fn (voce "Esporta CSV"), aggiorna?:fn (predefinito: ricarica la pagina)}.
 * Restituisce l'elemento <section>; el.corpo e' il contenitore del contenuto.
 */
function wg(opz){
  var idT='wg-t-'+opz.nome;
  function espandi(){if(opz.onEspandi)opz.onEspandi();else vaiEspanso(opz.nome);}
  function aggiorna(){if(opz.aggiorna)opz.aggiorna();else carica();}
  function copiaLink(){copiaTesto(urlEspanso(opz.nome,''),'Link copiato');}
  var bEsp=E('button',{type:'button',class:'btn ghost ic wg-btn wg-esp','aria-label':'Espandi '+opz.titolo,title:'Espandi','aria-haspopup':'dialog','aria-controls':'espanso',on:{click:espandi}},I('maximize','s'));
  var bMenu=E('button',{type:'button','data-pop':'1',class:'btn ghost ic wg-btn','aria-label':'Altre azioni: '+opz.titolo,title:'Altre azioni','aria-haspopup':'menu',on:{click:function(e){
    var voci=[{testo:'Espandi',icona:'maximize',fn:espandi}];
    if(opz.report)voci.push({testo:'Apri in Report',icona:'report',fn:function(){vai(opz.report);}});
    if(opz.csv)voci.push({testo:'Esporta CSV',icona:'scarica',fn:opz.csv});
    voci.push({testo:'Copia link',icona:'copia',fn:copiaLink});
    voci.push({sep:1});
    voci.push({testo:'Aggiorna',icona:'riapri',fn:aggiorna});
    popover(e.currentTarget,vociMenu(voci),{destra:true});
  }}},I('altro','s'));
  var testa=E('div',{class:'wg-h'},[E('h3',{class:'wg-t'+(opz.titoloNascosto?' sr':''),id:idT,text:opz.titolo}),opz.sotto?E('span',{class:'wg-s s13',text:opz.sotto}):null,E('span',{class:'sp'}),opz.controlli||null,bEsp,bMenu]);
  var corpo=E('div',{class:'wg-b'},opz.corpo||null);
  var el=E('section',{class:'wg '+(opz.classe||''),id:'wg-'+opz.nome,role:'region','aria-labelledby':idT,tabindex:'-1'},[testa,corpo]);
  el.corpo=corpo;
  return el;
}
/** Sostituisce il corpo del widget con il messaggio di errore e il pulsante Riprova. */
function wgErrore(el,riprova){
  el.corpo.textContent='';
  el.corpo.appendChild(E('div',{class:'wg-err',role:'alert'},[I('allarme','s'),E('span',null,['Non riesco a caricare questi dati · ',E('button',{type:'button',class:'wg-ri',text:'Riprova',on:{click:riprova}})])]));
}
/** Segmentato piccolo (28 px): voci = [[valore, testo]]; onScelta(valore). */
function segPicc(voci,corrente,onScelta,etichetta){
  return E('div',{class:'seg sm',role:'group','aria-label':etichetta},voci.map(function(v){
    var su=String(v[0])===String(corrente);
    return E('button',{type:'button',class:su?'on':'','aria-pressed':su?'true':'false',text:v[1],on:{click:function(){if(!su)onScelta(v[0]);}}});
  }));
}
/** Ridisegna un grafico quando cambia l'altezza disponibile del contenitore (disegna(h) restituisce il nodo). */
function altezzaFill(fill,disegna,errore){
  var H0=0;
  function ok(){
    var h=Math.floor(fill.clientHeight);
    if(h<60||Math.abs(h-H0)<2)return;
    H0=h;fill.textContent='';
    try{fill.appendChild(disegna(h));}catch(e){if(errore)errore();}
  }
  if(window.ResizeObserver){new ResizeObserver(ok).observe(fill);}else ok();
  return function(){H0=0;ok();};
}

// ---------------------------------------------------------------- CSV sul client (Blob + download), senza passare dal server
/** Una cella: numeri con la virgola decimale (Excel italiano), testo tra virgolette se contiene ; " o a capo, e protetto dalle formule (= + - @ in testa). */
function csvCella(v){
  if(v==null)return '';
  if(typeof v==='number')return isFinite(v)?String(Math.round(v*100)/100).replace('.',','):'';
  var s=String(v);
  if(/^[=+\-@\t\r]/.test(s))s="'"+s;
  return /[;"\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;
}
/** Testo CSV con separatore ; e righe CRLF: intestazioni = [testo], righe = [[valore]]. */
function csvTesto(intestazioni,righe){
  return [intestazioni].concat(righe).map(function(r){return r.map(csvCella).join(';');}).join('\r\n')+'\r\n';
}
/** Scarica un CSV (con il BOM, cosi' Excel legge gli accenti): nome del file, intestazioni, righe. */
function scaricaCsv(nome,intestazioni,righe){
  var blob=new Blob(['﻿'+csvTesto(intestazioni,righe)],{type:'text/csv;charset=utf-8'});
  var url=URL.createObjectURL(blob),a=E('a',{href:url,download:nome});
  document.body.appendChild(a);a.click();document.body.removeChild(a);
  setTimeout(function(){URL.revokeObjectURL(url);},4000);
}
function copiaTesto(testo,ok0){
  var ok=function(){avviso(ok0||'Copiato');},ko=function(){avviso('Non riesco a copiare il link',true);};
  try{navigator.clipboard.writeText(testo).then(ok,ko);}catch(e){ko();}
}

// ---------------------------------------------------------------- pannello di espansione
/** ESPANSI[nome] = {titolo, report?, disponibile(), costruisci(P)}: i contenuti estesi (espansi.ts). ESP = pannello aperto, ESP_CLIC = l'ultima apertura viene da un clic. */
var ESPANSI={},ESP=null,ESP_CLIC=false,ESP_ORIG=null,EASE_ESP='cubic-bezier(.2,.8,.2,1)';
function hashEspanso(nome,param){return '#/oggi/w/'+enc(nome)+(param?'/'+enc(param):'');}
function urlEspanso(nome,param){return location.origin+location.pathname+hashEspanso(nome,param);}
/** True se il pannello e' aperto e non sta gia' chiudendosi. */
function espansoAperto(){return Boolean(ESP&&!ESP.chiude);}
/** Apre il pannello con un clic: cambia l'hash (Indietro lo chiude) e ricorda il pulsante da cui si e' partiti. */
function vaiEspanso(nome,param){
  var h=hashEspanso(nome,param);
  if(location.hash===h)return;
  ESP_CLIC=true;ESP_ORIG=document.activeElement;
  location.hash=h;
}
/** Chiusura voluta dall'utente (Esc, pulsante, velo): con un clic di apertura si torna indietro nella cronologia, altrimenti si va a #/oggi. */
function richiediChiusura(){
  if(!ESP||ESP.chiude)return;
  if(ESP.viaClic)history.back();else location.hash='#/oggi';
}
/** Trasformazione che porta il pannello (a riposo) sul rettangolo r0: partenza e arrivo della FLIP. */
function flipVerso(pan,r0){
  var r1=pan.getBoundingClientRect();
  return 'translate('+(r0.left-r1.left)+'px,'+(r0.top-r1.top)+'px) scale('+(r0.width/Math.max(r1.width,1))+','+(r0.height/Math.max(r1.height,1))+')';
}
function rettangoloWidget(nome){
  var w=$('#wg-'+nome);if(!w||!w.getClientRects().length)return null;
  var r=w.getBoundingClientRect();return r.width>8&&r.height>8?r:null;
}
function visibileEl(el){return Boolean(el&&el.isConnected&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');}
/** Elementi raggiungibili con Tab dentro il pannello, nell'ordine del documento. */
function focalizzabili(pan){
  return $$('a[href],button,input,select,textarea,[tabindex]',pan).filter(function(el){
    if(el.disabled||el.getAttribute('tabindex')==='-1'||el.closest('[hidden],[inert]'))return false;
    return visibileEl(el);
  });
}
function tastiEspanso(ev){
  if(!ESP||ESP.chiude)return;
  if(ev.key==='Tab'){
    var f=focalizzabili(ESP.pan),i=f.indexOf(document.activeElement);
    if(!f.length){ev.preventDefault();ESP.h2.focus();return;}
    if(ev.shiftKey){if(i<=0){ev.preventDefault();f[f.length-1].focus();}}
    else if(i<0||i===f.length-1){ev.preventDefault();f[0].focus();}
    return;
  }
  if((ev.key==='f'||ev.key==='F')&&!ev.metaKey&&!ev.ctrlKey&&!ev.altKey){
    var t=ev.target&&ev.target.tagName;
    if(t==='INPUT'||t==='TEXTAREA'||t==='SELECT')return;
    ev.preventDefault();ESP.pieno();
  }
}
// il fuoco non esce dal pannello: se finisce altrove (barra del browser, dietro il velo) torna sul titolo; menu, finestre e avvisi restano ammessi
document.addEventListener('focusin',function(ev){
  if(!espansoAperto())return;
  var t=ev.target;
  if(ESP.pan.contains(t)||(t.closest&&t.closest('.pop,#modale,#palette,#avviso,#otp,.tip')))return;
  ESP.h2.focus({preventScroll:true});
});
/**
 * Apre il pannello del widget "nome". Restituisce false se non esiste o non e' disponibile (ruolo senza importi, dati assenti).
 * P (passato a ESPANSI[nome].costruisci) = {nome, param, corpo, ctr (controlli dell'intestazione), imposta(param), impostaCsv(fn), alChiudere:[fn], chiudi()}.
 */
function apriEspanso(nome,param){
  var def=ESPANSI[nome];
  param=param||'';
  if(!def||!def.disponibile())return false;
  if(ESP&&ESP.chiude)finisciChiusura();
  if(ESP&&ESP.nome===nome){if(ESP.param!==param){ESP.param=param;ESP.rifai(param);}return true;}
  if(ESP)chiudiEspansoSubito();
  var origine=ESP_ORIG&&ESP_ORIG!==document.body?ESP_ORIG:null,viaClic=ESP_CLIC;
  ESP_ORIG=null;ESP_CLIC=false;chiudiPop();tipNascondi();
  var P={nome:nome,param:param,csv:null,alChiudere:[]};
  var h2=E('h2',{id:'esp-t',class:'esp-t',tabindex:'-1',text:def.titolo});
  var ctr=E('div',{class:'esp-ctr'}),corpo=E('div',{class:'esp-c'});
  // lungo: sugli schermi larghi il pulsante mostra anche il testo; il nome accessibile (aria-label) c'e' sempre
  function bott(icona,testo,tasto,fn,lungo){
    return E('button',{type:'button',class:'btn ghost esp-b'+(lungo?' esp-bl':''),title:testo+(tasto?' ('+tasto+')':''),'aria-label':testo,on:{click:fn}},[I(icona,'s'),E('span',{class:'esp-bt',text:testo})]);
  }
  var bCsv=bott('scarica','Esporta CSV','',function(){if(P.csv)P.csv();},true);bCsv.disabled=true;
  var bPieno=bott('maximize','Schermo intero','f',function(){ESP.pieno();});
  var bChiudi=E('button',{type:'button',class:'btn ghost esp-b esp-x',title:'Chiudi (Esc)','aria-label':'Chiudi',on:{click:richiediChiusura}},[I('chiudi','s'),E('kbd',{text:'Esc'})]);
  var testa=E('header',{class:'esp-h'},[h2,ctr,E('span',{class:'sp'}),
    bott('copia','Copia link','',function(){copiaTesto(urlEspanso(nome,ESP?ESP.param:param),'Link copiato');},true),
    bCsv,
    def.report?bott('report','Apri in Report','',function(){vai(def.report);},true):null,
    bPieno,bChiudi]);
  var dentro=E('div',{class:'esp-in'},[testa,corpo]);
  var pan=E('section',{class:'esp-p',role:'dialog','aria-modal':'true','aria-labelledby':'esp-t'},dentro);
  var velo=E('div',{class:'esp-velo',on:{click:richiediChiusura}});
  var cont=$('#espanso');cont.textContent='';cont.appendChild(velo);cont.appendChild(pan);cont.hidden=false;
  pan.addEventListener('keydown',tastiEspanso);
  P.corpo=corpo;P.ctr=ctr;P.titolo=function(t){h2.textContent=t;};
  P.imposta=function(p){P.param=p||'';if(ESP)ESP.param=P.param;try{history.replaceState(null,'',hashEspanso(nome,P.param));}catch(e){}};
  P.impostaCsv=function(fn){P.csv=fn||null;bCsv.disabled=!fn;};
  P.chiudi=richiediChiusura;
  ESP={nome:nome,param:param,def:def,P:P,pan:pan,velo:velo,dentro:dentro,h2:h2,origine:origine,viaClic:viaClic,chiude:false,chiudeAnim:null};
  ESP.pieno=function(){
    var r0=pan.getBoundingClientRect(),su=pan.classList.toggle('pieno');
    bPieno.title='Schermo intero (f)';bPieno.setAttribute('aria-pressed',su?'true':'false');
    bPieno.replaceChild(I(su?'riduci':'maximize','s'),bPieno.firstChild);
    bPieno.setAttribute('aria-label',su?'Esci da schermo intero':'Schermo intero');
    if(!RIDOTTO&&pan.animate)pan.animate([{transform:flipVerso(pan,r0)},{transform:'none'}],{duration:200,easing:EASE_ESP});
  };
  ESP.rifai=function(p){P.param=p;corpo.textContent='';P.alChiudere.splice(0).forEach(function(f){try{f();}catch(e){}});try{def.costruisci(P);}catch(e){erroreRiquadro(corpo);}};
  $('#app').setAttribute('inert','');
  // FLIP: dal widget al pannello (rect0 -> rect1); il contenuto entra in dissolvenza dopo 120 ms. Con meno movimento solo dissolvenza.
  if(pan.animate){
    var r0=rettangoloWidget(nome);
    velo.animate([{opacity:0},{opacity:1}],{duration:RIDOTTO?120:200,easing:'ease-out'});
    if(RIDOTTO||!r0)pan.animate([{opacity:0},{opacity:1}],{duration:120,easing:'ease-out'});
    else{
      pan.animate([{transform:flipVerso(pan,r0),opacity:.6},{transform:'none',opacity:1}],{duration:260,easing:EASE_ESP});
      dentro.animate([{opacity:0},{opacity:1}],{duration:200,delay:120,easing:'ease-out',fill:'backwards'});
    }
  }
  try{def.costruisci(P);}catch(e){erroreRiquadro(corpo);}
  h2.focus({preventScroll:true});
  return true;
}
function erroreRiquadro(corpo){
  corpo.textContent='';
  corpo.appendChild(E('div',{class:'wg-err',role:'alert'},[I('allarme','s'),E('span',{text:'Non riesco a mostrare questa vista. Chiudi il pannello e riprova.'})]));
}
function pulisciEspanso(e){
  (e.P.alChiudere||[]).splice(0).forEach(function(f){try{f();}catch(x){}});
}
/** Il fuoco torna dove si era: il pulsante d'origine, altrimenti "Espandi" del widget (se visibile), altrimenti il widget. */
function fuocoDopoEspanso(e){
  var cand=[e.origine,$('#wg-'+e.nome+' .wg-esp'),$('#wg-'+e.nome)];
  for(var i=0;i<cand.length;i++)if(visibileEl(cand[i])){cand[i].focus({preventScroll:true});return;}
}
/** Chiusura animata (dalla rotta): l'inverso della FLIP verso il widget; il fuoco torna subito sul pulsante d'origine. */
function chiudiEspanso(){
  var e=ESP;
  if(!e||e.chiude)return;
  e.chiude=true;
  pulisciEspanso(e);chiudiPop();tipNascondi();
  $('#app').removeAttribute('inert');
  fuocoDopoEspanso(e);
  var fin=false;function fatto(){if(fin)return;fin=true;if(ESP===e)finisciChiusura();}
  setTimeout(fatto,480);
  if(!e.pan.animate){fatto();return;}
  e.pan.getAnimations().forEach(function(a){a.cancel();});
  e.velo.animate([{opacity:1},{opacity:0}],{duration:RIDOTTO?120:220,easing:'ease-in',fill:'forwards'});
  var r0=RIDOTTO?null:rettangoloWidget(e.nome),an;
  if(r0){
    e.dentro.animate([{opacity:1},{opacity:0}],{duration:100,fill:'forwards'});
    an=e.pan.animate([{transform:'none',opacity:1},{transform:flipVerso(e.pan,r0),opacity:.6}],{duration:220,easing:EASE_ESP,fill:'forwards'});
  }else an=e.pan.animate([{opacity:1},{opacity:0}],{duration:120,easing:'ease-in',fill:'forwards'});
  an.onfinish=fatto;
}
function finisciChiusura(){
  var e=ESP;if(!e)return;
  ESP=null;
  var c=$('#espanso');c.hidden=true;c.textContent='';
}
/** Chiusura immediata, senza animazione e senza toccare il fuoco: si cambia pagina. */
function chiudiEspansoSubito(){
  var e=ESP;if(!e)return;
  if(!e.chiude){pulisciEspanso(e);$('#app').removeAttribute('inert');}
  ESP=null;
  var c=$('#espanso');c.hidden=true;c.textContent='';
}
`;

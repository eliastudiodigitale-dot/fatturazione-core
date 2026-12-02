// Guscio comune dei widget della home Oggi (#52, #53): stessa intestazione (titolo, sottotitolo, controlli, "espandi", menu "..."), stesso corpo, stessa interazione.
// Il pannello di espansione vero e proprio e' un pezzo a parte: qui c'e' solo l'aggancio (opz.onEspandi, altrimenti la rotta #/oggi/w/<nome>).
// Regole per chi modifica: niente backtick né "${" (è String.raw); DOM solo con E, T e S2; nessuno style="" (CSP).
export const WIDGET = String.raw`
/**
 * Guscio di un widget. opz = {nome, titolo, sotto?, controlli?:[nodi], titoloNascosto? (il titolo resta solo per i lettori di schermo), corpo?:nodo|[nodi], classe?, onEspandi?, report?:'rotta' (voce "Apri in Report"),
 *   csv?:fn (voce "Esporta CSV"), aggiorna?:fn (predefinito: ricarica la pagina)}.
 * Restituisce l'elemento <section>; el.corpo e' il contenitore del contenuto.
 */
function wg(opz){
  var idT='wg-t-'+opz.nome;
  function espandi(){if(opz.onEspandi)opz.onEspandi();else vai('oggi/w/'+opz.nome);}
  function aggiorna(){if(opz.aggiorna)opz.aggiorna();else carica();}
  function copiaLink(){
    var url=location.origin+location.pathname+'#/oggi/w/'+opz.nome;
    var ok=function(){avviso('Link copiato');},ko=function(){avviso('Non riesco a copiare il link',true);};
    try{navigator.clipboard.writeText(url).then(ok,ko);}catch(e){ko();}
  }
  // aria-haspopup="dialog" si aggiunge quando esiste il pannello di espansione (pezzo P7)
  var bEsp=E('button',{type:'button',class:'btn ghost ic wg-btn wg-esp','aria-label':'Espandi '+opz.titolo,title:'Espandi',on:{click:espandi}},I('maximize','s'));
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
`;

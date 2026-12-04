// Motore dei grafici in SVG puro, riusabile: linee/aree interattive (lineChart), ciambella (donut), minigrafico (spark), anello (anello),
// tooltip condiviso (un solo nodo .tip). Niente dati di esempio: tutto arriva dai chiamanti.
// Regole per chi modifica: niente backtick né "${" (è String.raw); DOM solo con E, T e S2 (mai innerHTML con i dati);
// nessuno style="" (CSP): ammessi style.setProperty, style.left/top ed el.animate; il movimento solo se RIDOTTO è falso.
export const GRAFICI = String.raw`
var NS_SVG='http://www.w3.org/2000/svg';
function S2(tag,a,txt){var e=document.createElementNS(NS_SVG,tag);Object.keys(a||{}).forEach(function(k){e.setAttribute(k,a[k]);});if(txt!=null)e.textContent=txt;return e;}
var GSEQ=0;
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
/** Numero "bello" (1, 2, 2.5, 3, 4, 5, 6, 8, 10 per una potenza di dieci) non inferiore a x: per i passi della griglia. */
function bello(x){
  if(!(x>0))return 1;
  var p=Math.pow(10,Math.floor(Math.log(x)/Math.LN10)),f=x/p,s=[1,2,2.5,3,4,5,6,8,10];
  for(var i=0;i<s.length;i++)if(f<=s[i]+1e-9)return s[i]*p;
  return 10*p;
}
/** '2026-12-01' -> '01/12'; settimane e mesi restano come arrivano. */
function etichettaPeriodo(p){var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(p);return m?m[3]+'/'+m[2]:/^(\d{4})-(\d{2})$/.exec(p)?p.slice(5)+'/'+p.slice(2,4):p;}
/** '2026-12-01' -> '01/12/2026'. */
function titoloPeriodo(p){var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(p);return m?m[3]+'/'+m[2]+'/'+m[1]:/^(\d{4})-(\d{2})$/.exec(p)?p.slice(5)+'/'+p.slice(0,4):String(p);}
function lunghezza(pt){var l=0;for(var i=1;i<pt.length;i++)l+=Math.hypot(pt[i][0]-pt[i-1][0],pt[i][1]-pt[i-1][1]);return Math.round(l*1.1)+10;}

/** Disegna un grafico alla larghezza reale del contenitore e lo ridisegna quando cambia (ResizeObserver). Usato dai grafici a colonne. */
function adatta(box,disegna){
  var W0=0;
  function draw(w){w=Math.round(w);if(w<120||w===W0)return;W0=w;box.textContent='';box.appendChild(disegna(w));}
  if(window.ResizeObserver){var ro=new ResizeObserver(function(es){draw(es[0].contentRect.width);});ro.observe(box);}
  else draw(720);
  return box;
}

// ---------------------------------------------------------------- tooltip condiviso (un solo nodo, posizionato via JS)
var TIP=null,TIP_T=null;
function tipNodo(){
  if(!TIP){
    TIP=E('div',{class:'tip',role:'presentation','aria-hidden':'true'});document.body.appendChild(TIP);
    // WCAG 1.4.13 (hoverable): il puntatore puo' passare dal grafico al tooltip senza che sparisca; sparisce quando lo lascia
    TIP.addEventListener('pointerenter',tipTrattieni);TIP.addEventListener('pointerleave',tipRilascia);
    window.addEventListener('scroll',tipNascondi,true);window.addEventListener('hashchange',tipNascondi);
  }
  return TIP;
}
function tipTrattieni(){if(TIP_T){clearTimeout(TIP_T);TIP_T=null;}}
/** Nasconde subito (Esc, scorrimento, cambio pagina, fuoco perso). */
function tipNascondi(){tipTrattieni();if(TIP)TIP.classList.remove('on');}
/** Nasconde dopo 300 ms (puntatore uscito dall'elemento): annullato se entra nel tooltip o in un altro elemento con tooltip. */
function tipRilascia(){tipTrattieni();TIP_T=setTimeout(function(){TIP_T=null;if(TIP)TIP.classList.remove('on');},300);}
/** c = {titolo, righe:[{classe, nome, valore, delta:{testo,classe}|null}], nota?: riga di spiegazione sotto i valori, invito?: riga finale ("Clic per aprire"), invitoTesto?: come si legge a voce} -> {nodi, testo}. */
function tipDisegna(c){
  var nodi=[],testo=[];
  if(c.titolo){nodi.push(E('div',{class:'tp-h',text:c.titolo}));testo.push(c.titolo);}
  c.righe.forEach(function(r){
    var d=E('i',{class:'tp-d'+(r.tratto?' trt':'')});d.style.setProperty('--c','var(--'+r.classe+')');
    nodi.push(E('div',{class:'tp-r'},[d,E('span',{class:'tp-n',text:r.nome}),E('b',{class:'tp-v',text:r.valore}),r.delta?E('span',{class:'dl '+r.delta.classe,text:r.delta.testo}):E('span')]));
    testo.push(r.nome+' '+r.valore+(r.delta?' '+r.delta.testo:''));
  });
  if(c.nota){nodi.push(E('div',{class:'tp-nota',text:c.nota}));testo.push(c.nota);}
  if(c.invito){nodi.push(E('div',{class:'tp-i',text:c.invito}));testo.push(c.invitoTesto||c.invito);}
  if(!c.righe.length){nodi.push(E('div',{class:'tp-n',text:'Nessun dato'}));testo.push('nessun dato');}
  return {nodi:nodi,testo:testo.join(', ')};
}
/**
 * Mostra il tooltip accanto al punto (cx, cy) in coordinate della finestra; si ribalta quando tocca il bordo.
 * attorno = rettangolo da non coprire (left, right, top, bottom): il tooltip va sopra, centrato, o sotto se sopra non c'è posto.
 * Con il fuoco da tastiera attorno e' il rettangolo dell'intero widget (non del solo grafico): cosi' il tooltip non copre mai il titolo e i controlli del widget.
 */
function tipMostra(c,cx,cy,attorno){
  var t=tipNodo(),d=tipDisegna(c);
  tipTrattieni();
  t.textContent='';d.nodi.forEach(function(n){t.appendChild(n);});
  var w=t.offsetWidth,h=t.offsetHeight,sx=cx+16,sy=cy-h/2;
  if(sx+w>window.innerWidth-8)sx=cx-16-w;
  if(attorno){sx=(attorno.left+attorno.right)/2-w/2;sy=attorno.top-h-8;if(sy<8)sy=attorno.bottom+8;}
  sx=Math.max(8,sx);sy=Math.max(8,Math.min(sy,window.innerHeight-h-8));
  t.style.left=Math.round(sx)+'px';t.style.top=Math.round(sy)+'px';
  t.classList.add('on');
  return d.testo;
}
/** Tooltip per un elemento qualsiasi (colonne, barre): titolo e una riga nome/valore. */
function tipSu(el,titolo,nome,valore,classe){
  function mostra(ev){tipMostra({titolo:titolo,righe:[{classe:classe||'ch1',nome:nome,valore:valore}]},ev.clientX,ev.clientY);}
  el.addEventListener('pointerenter',mostra);el.addEventListener('pointermove',mostra);el.addEventListener('pointerleave',tipRilascia);
}

// ---------------------------------------------------------------- grafico a linee e aree
/** Animazione d'ingresso di un elemento SVG (solo senza prefers-reduced-motion): 'draw' disegna il tratto, 'fade' dissolve. */
function entra(el,modo,dissolvi){
  if(RIDOTTO||!modo||!el.animate)return;
  try{
    if(modo==='fade'||dissolvi)el.animate([{opacity:0},{opacity:1}],{duration:modo==='fade'?200:700,easing:'ease-out'});
    else if(el.getTotalLength){var l=Math.ceil(el.getTotalLength())+2;el.animate([{strokeDasharray:l+' '+l,strokeDashoffset:l},{strokeDasharray:l+' '+l,strokeDashoffset:0}],{duration:800,easing:'cubic-bezier(.2,.8,.2,1)'});}
  }catch(e){}
}
/**
 * Grafico a linee interattivo.
 * o.serie = [{chiave, nome, classe ('ch1'..'ch6'), valori:[numero|null per ogni x], tratteggio?, area?, parziale? (indice del punto non ancora chiuso),
 *   collega? (chiave di una serie da cui parte il tratteggio), confronta? (chiave della serie per la differenza % nel tooltip), migliore? ('alto'|'basso')}]
 * o.x = etichette dell'asse; o.titoli? = titoli del tooltip; o.fmt = formato dei valori; o.fmtTip? = formato nel tooltip; o.altezza; o.onClick(i)? (clic o Invio sul punto);
 * o.cliccabile(i)? = false per i punti dove il clic non fa nulla (senza invito nel tooltip); o.invito? = testo nel tooltip dei punti cliccabili (predefinito "Clic per aprire");
 * o.idBase? = prefisso unico: salva con pref() quali serie sono accese; o.legendaIn? = nodo che riceve la legenda; o.titolo? = per aria-label;
 * o.vuoto? = {titolo, sotto, icona} quando non ci sono dati; o.selezionato? = indice del punto evidenziato con una linea fissa (si cambia dopo con el.seleziona(i)).
 */
function lineChart(o){
  var seq=++GSEQ,serie=o.serie,n=o.x.length,H=o.altezza||200,fmt=o.fmt||num,fmtTip=o.fmtTip||fmt,idBase=o.idBase||'';
  var T0=12,B=28,R0=16,L=40,W=0,passo=0,vis={},perChiave={};
  serie.forEach(function(s){perChiave[s.chiave]=s;vis[s.chiave]=idBase?pref('gr.'+idBase+'.'+s.chiave,'1')!=='0':true;});
  if(!serie.some(function(s){return vis[s.chiave];}))serie.forEach(function(s){vis[s.chiave]=true;});
  if(!n||!serie.some(function(s){return s.valori.some(function(v){return v!=null&&v>0;});})){
    var vv=o.vuoto||{};
    if(o.legendaIn)o.legendaIn.textContent='';
    return vuoto(vv.titolo||'Nessun dato nel periodo',vv.sotto==null?'I numeri compaiono quando arrivano i dati dalle integrazioni.':vv.sotto,vv.icona||'report');
  }
  var titoli=o.titoli||o.x;
  // intervallo coperto da ogni serie: da ini a fin (parziale esclude il punto non chiuso)
  var rec=serie.map(function(s){
    var ini=-1,fin=-1,i;
    for(i=0;i<n;i++)if(s.valori[i]!=null){if(ini<0)ini=i;fin=i;}
    var tracciato=s.parziale!=null&&s.parziale<=fin?s.parziale-1:fin;
    return {s:s,ini:ini,fin:tracciato,linea:null,solo:null,area:null,parz:null,dot:null};
  });
  var perRec={};rec.forEach(function(r){perRec[r.s.chiave]=r;});

  // scala: 4 linee di griglia, passo "bello"
  function massimo(tutte){var m=0;serie.forEach(function(s){if(!tutte&&!vis[s.chiave])return;s.valori.forEach(function(v){if(v!=null&&v>m)m=v;});});return m;}
  function topPer(m){var p=bello(m*1.05/4);if(!o.decimali&&p!==Math.round(p))p=Math.ceil(p);return 4*p;}
  var topTutte=topPer(massimo(true));
  var maxEt=0;for(var k0=0;k0<=4;k0++)maxEt=Math.max(maxEt,fmt(topTutte*k0/4).length);
  L=Math.max(36,Math.ceil(maxEt*7.4)+16);
  var topObiettivo=topPer(massimo(false)),topCorr=topObiettivo,animTop=0;
  function X(i){return n>1?L+i*passo:L+(W-L-R0)/2;}
  function Y(v,top){return T0+(H-B-T0)*(1-v/top);}

  // nodi
  var radice=E('div',{class:'gx-c'}),box=E('div',{class:'chw'}),leg=E('div',{class:'leg gl',role:'group','aria-label':'Serie visibili'});
  var live=E('div',{class:'sr','aria-live':'polite','aria-atomic':'true'});
  box.style.setProperty('min-height',H+'px');
  var tab=E('div',{class:'sr'},E('table',null,[E('caption',{text:o.titolo||'Dati del grafico'}),E('thead',null,E('tr',null,[E('th',{scope:'col',text:'Periodo'})].concat(serie.map(function(s){return E('th',{scope:'col',text:s.nome});})))),
    E('tbody',null,o.x.map(function(x,i){return E('tr',null,[E('th',{scope:'row',text:titoli[i]})].concat(serie.map(function(s){return E('td',{text:s.valori[i]==null?'-':fmtTip(s.valori[i])});})));}))]));
  if(o.legendaIn){o.legendaIn.textContent='';o.legendaIn.appendChild(leg);radice.appendChild(box);}
  else{radice.appendChild(leg);radice.appendChild(box);}
  radice.appendChild(live);radice.appendChild(tab);

  var svg=null,gG,gA,gL,gD,cross,hit,gridL=[],gridT=[],att=-1,primo=true,selIdx=o.selezionato==null?-1:o.selezionato,selLn=null;
  function visibili(){return serie.filter(function(s){return vis[s.chiave];});}
  function etichetta(){return (o.titolo||'Grafico')+': '+visibili().map(function(s){return s.nome;}).join(', ')+'. '+n+' punti, da '+o.x[0]+' a '+o.x[n-1]+'. Frecce sinistra e destra per scorrere i punti.';}

  // legenda: button con aria-pressed
  var bott={};
  function stato(){serie.forEach(function(s){bott[s.chiave].setAttribute('aria-pressed',vis[s.chiave]?'true':'false');});}
  function salva(){if(idBase)serie.forEach(function(s){setPref('gr.'+idBase+'.'+s.chiave,vis[s.chiave]?'1':'0');});}
  function alterna(s,alt){
    var pre={};serie.forEach(function(x){pre[x.chiave]=vis[x.chiave];});
    if(alt){var solo=serie.every(function(x){return vis[x.chiave]===(x===s);});serie.forEach(function(x){vis[x.chiave]=solo?true:x===s;});}
    else{if(vis[s.chiave]&&visibili().length===1)return;vis[s.chiave]=!vis[s.chiave];}
    salva();stato();
    if(svg){
      svg.setAttribute('aria-label',etichetta());
      disegnaSerie(function(x){return vis[x.chiave]&&!pre[x.chiave]?'fade':null;});
      aTop(topPer(massimo(false)));
      if(att>=0)attiva(att,null);
    }
  }
  serie.forEach(function(s){
    var sw=E('span',{class:'sw'+(s.tratteggio?' trt':'')});sw.style.setProperty('--c','var(--'+s.classe+')');
    var b=E('button',{type:'button',class:'lgb','aria-pressed':'true',title:'Clic: mostra o nascondi. Alt+clic: solo questa.',on:{click:function(ev){alterna(s,ev.altKey);}}},[sw,s.nome]);
    bott[s.chiave]=b;leg.appendChild(b);
  });
  stato();

  // contenuto del tooltip per il punto i
  function contenuto(i){
    var righe=[];
    serie.forEach(function(s){
      if(!vis[s.chiave])return;
      var v=s.valori[i];if(v==null)return;
      var rif=s.confronta&&vis[s.confronta]?perChiave[s.confronta]:null,dl=null,parz=s.parziale===i;
      if(rif&&!parz&&rif.valori[i]!=null&&rif.valori[i]!==0){
        var p=Math.round((v-rif.valori[i])/Math.abs(rif.valori[i])*100);
        dl={testo:(p>0?'+':'')+p+'%',classe:p===0?'':((s.migliore==='basso'?p<=0:p>=0)?'su':'giu')};
      }
      righe.push({classe:s.classe,nome:s.nome+(parz?' · in corso':''),valore:fmtTip(v),delta:dl,tratto:s.tratteggio});
    });
    var c={titolo:titoli[i],righe:righe};
    if(cliccaSu(i)){c.invito=o.invito||'Clic per aprire';c.invitoTesto=o.invito||'Invio per aprire';}
    return c;
  }
  function cliccaSu(i){return Boolean(o.onClick)&&(!o.cliccabile||Boolean(o.cliccabile(i)));}

  // punti del tracciato di una serie, con raccordo dal tratteggio alla serie collegata
  function percorso(r,top){
    var p=[],i;
    if(r.s.collega&&perRec[r.s.collega]){var c=perRec[r.s.collega];if(c.fin>=0&&c.fin<r.ini)p.push([X(c.fin),Y(c.s.valori[c.fin]||0,top)]);}
    for(i=r.ini;i>=0&&i<=r.fin;i++)p.push([X(i),Y(r.s.valori[i]||0,top)]);
    return p;
  }
  // aggiorna le coordinate di griglia e tracciati alla scala corrente (usato anche nella transizione dell'asse Y)
  function posiziona(){
    for(var k=0;k<=4;k++){var y=Y(topCorr*k/4,topCorr);gridL[k].setAttribute('y1',y);gridL[k].setAttribute('y2',y);gridT[k].setAttribute('y',y+4);gridT[k].textContent=fmt(topCorr*k/4);}
    rec.forEach(function(r){
      if(!vis[r.s.chiave])return;
      var p=percorso(r,topCorr);
      if(r.linea&&p.length>1){
        var d=curva(p);r.linea.setAttribute('d',d);
        if(r.area)r.area.setAttribute('d',d+' L'+p[p.length-1][0]+','+(H-B)+' L'+p[0][0]+','+(H-B)+' Z');
      }
      if(r.solo&&p.length){r.solo.setAttribute('cx',p[p.length-1][0]);r.solo.setAttribute('cy',p[p.length-1][1]);}
      if(r.parz){r.parz.setAttribute('cx',X(r.s.parziale));r.parz.setAttribute('cy',Y(r.s.valori[r.s.parziale]||0,topCorr));}
      if(r.dot&&att>=0&&r.s.valori[att]!=null){r.dot.setAttribute('cy',Y(r.s.valori[att],topCorr));}
    });
  }
  // transizione dell'asse Y: 200 ms, solo senza prefers-reduced-motion
  function aTop(nuovo){
    topObiettivo=nuovo;
    var id=++animTop;
    if(RIDOTTO||!window.requestAnimationFrame){topCorr=nuovo;posiziona();return;}
    var da=topCorr,t0=null;
    if(da===nuovo)return;
    function f(t){
      if(id!==animTop)return;
      if(t0==null)t0=t;
      var p=Math.min(1,(t-t0)/200),e=1-Math.pow(1-p,3);
      topCorr=p>=1?nuovo:da+(nuovo-da)*e;posiziona();
      if(p<1)requestAnimationFrame(f);
    }
    requestAnimationFrame(f);
  }
  // crea linee, aree e punti delle serie visibili (modo(s) = 'draw' | 'fade' | null)
  function disegnaSerie(modo){
    gA.textContent='';gL.textContent='';gD.textContent='';
    var nuovi=[];
    // le serie più in primo piano (prime nell'elenco) sopra le altre; il tratteggio per ultimo
    var ordine=rec.filter(function(r){return !r.s.tratteggio;}).reverse().concat(rec.filter(function(r){return r.s.tratteggio;}));
    ordine.forEach(function(r){
      var s=r.s;r.linea=r.solo=r.area=r.parz=r.dot=null;
      if(!vis[s.chiave])return;
      var p=percorso(r,topCorr),m=modo(s);
      if(p.length>1){
        if(s.area){
          r.area=S2('path',{'class':'ar',fill:'url(#gx'+seq+'-'+s.chiave+')'});gA.appendChild(r.area);nuovi.push([r.area,m,true]);
        }
        r.linea=S2('path',{'class':'l '+s.classe+(s.tratteggio?' tratt':'')});gL.appendChild(r.linea);nuovi.push([r.linea,m,Boolean(s.tratteggio)]);
      }else if(p.length===1){
        r.solo=S2('circle',{'class':'pt pf',r:4});r.solo.style.setProperty('--c','var(--'+s.classe+')');gL.appendChild(r.solo);nuovi.push([r.solo,m,true]);
      }
      if(s.parziale!=null&&s.valori[s.parziale]!=null){r.parz=S2('circle',{'class':'pt par',r:4});r.parz.style.setProperty('--c','var(--'+s.classe+')');gL.appendChild(r.parz);nuovi.push([r.parz,m,true]);}
    });
    rec.forEach(function(r){
      if(!vis[r.s.chiave])return;
      r.dot=S2('circle',{'class':'pt gp',r:4,visibility:'hidden'});r.dot.style.setProperty('--c','var(--'+r.s.classe+')');gD.appendChild(r.dot);
    });
    posiziona();
    nuovi.forEach(function(x){entra(x[0],x[1],x[2]);});
  }

  // interazione: crosshair, punti e tooltip
  function indiceDa(cx){
    var r=svg.getBoundingClientRect(),x=(cx-r.left)*(W/(r.width||W));
    return n<2?0:Math.max(0,Math.min(n-1,Math.round((x-L)/passo)));
  }
  function attiva(i,ev){
    att=i;
    if(hit){if(cliccaSu(i))hit.setAttribute('data-clic','1');else hit.removeAttribute('data-clic');}
    var x=Math.round(X(i))+0.5;
    cross.setAttribute('x1',x);cross.setAttribute('x2',x);cross.setAttribute('visibility','visible');
    var primoY=null;
    rec.forEach(function(r){
      if(!r.dot)return;
      var v=r.s.valori[i];
      if(v==null){r.dot.setAttribute('visibility','hidden');return;}
      var y=Y(v,topCorr);r.dot.setAttribute('cx',X(i));r.dot.setAttribute('cy',y);r.dot.setAttribute('visibility','visible');
      if(primoY==null)primoY=y;
    });
    var rc=svg.getBoundingClientRect(),k=rc.width/W;
    var testo=tipMostra(contenuto(i),rc.left+X(i)*k,ev?ev.clientY:rc.top+(primoY==null?H/2:primoY)*k);
    return testo;
  }
  function disattiva(ritarda){
    att=-1;
    if(!svg)return;
    cross.setAttribute('visibility','hidden');
    rec.forEach(function(r){if(r.dot)r.dot.setAttribute('visibility','hidden');});
    if(ritarda===true)tipRilascia();else tipNascondi();
  }
  function iniziale(){
    for(var j=0;j<rec.length;j++){var r=rec[j];if(!vis[r.s.chiave])continue;return r.s.parziale!=null&&r.s.valori[r.s.parziale]!=null?r.s.parziale:Math.max(0,r.fin);}
    return n-1;
  }
  function sposta(i){if(i<0)i=0;if(i>n-1)i=n-1;live.textContent=attiva(i,null);}
  function segnaSel(){
    if(!selLn)return;
    if(selIdx<0||selIdx>n-1){selLn.setAttribute('visibility','hidden');return;}
    var x=Math.round(X(selIdx))+0.5;selLn.setAttribute('x1',x);selLn.setAttribute('x2',x);selLn.setAttribute('visibility','visible');
  }
  radice.seleziona=function(i){selIdx=i==null?-1:i;segnaSel();};

  function costruisci(){
    passo=n>1?(W-L-R0)/(n-1):0;att=-1;
    svg=S2('svg',{'class':'ch gx',viewBox:'0 0 '+W+' '+H,role:'img',tabindex:0,'aria-label':etichetta()});
    var defs=S2('defs');
    serie.forEach(function(s){
      if(!s.area)return;
      var lg=S2('linearGradient',{id:'gx'+seq+'-'+s.chiave,x1:0,y1:0,x2:0,y2:1});
      lg.appendChild(S2('stop',{offset:'0%','stop-color':'var(--'+s.classe+')','stop-opacity':'.22'}));
      lg.appendChild(S2('stop',{offset:'100%','stop-color':'var(--'+s.classe+')','stop-opacity':'0'}));
      defs.appendChild(lg);
    });
    svg.appendChild(defs);
    gG=S2('g');gA=S2('g');gL=S2('g');gD=S2('g');
    gridL=[];gridT=[];
    for(var k=0;k<=4;k++){
      var ln=S2('line',{'class':k===0?'gr ax':'gr',x1:L,x2:W-R0,y1:0,y2:0}),tx=S2('text',{x:L-8,y:0,'text-anchor':'end'});
      gG.appendChild(ln);gG.appendChild(tx);gridL.push(ln);gridT.push(tx);
    }
    var maxX=0;o.x.forEach(function(x){maxX=Math.max(maxX,String(x).length);});
    var passoEt=n>1?Math.max(1,Math.ceil((maxX*7.4+14)/passo)):1;
    o.x.forEach(function(x,i){
      if((n-1-i)%passoEt!==0)return;
      gG.appendChild(S2('text',{x:X(i),y:H-7,'text-anchor':n>1&&i===0?'start':n>1&&i===n-1?'end':'middle'},x));
    });
    selLn=S2('line',{'class':'cross sel',y1:T0,y2:H-B,visibility:'hidden'});
    cross=S2('line',{'class':'cross',y1:T0,y2:H-B,visibility:'hidden'});
    hit=S2('rect',{'class':'hit',x:0,y:0,width:W,height:H-B+8,fill:'transparent'});
    svg.appendChild(gG);svg.appendChild(selLn);svg.appendChild(gA);svg.appendChild(gL);svg.appendChild(cross);svg.appendChild(gD);svg.appendChild(hit);
    topCorr=topObiettivo;
    disegnaSerie(function(){return primo?'draw':null;});
    primo=false;segnaSel();
    hit.addEventListener('pointermove',function(ev){var i=indiceDa(ev.clientX);attiva(i,ev);});
    hit.addEventListener('pointerdown',function(ev){attiva(indiceDa(ev.clientX),ev);});
    hit.addEventListener('pointerleave',function(){disattiva(true);});
    hit.addEventListener('click',function(ev){var i=indiceDa(ev.clientX);if(cliccaSu(i))o.onClick(i);});
    svg.addEventListener('focus',function(){if(att<0)sposta(iniziale());});
    svg.addEventListener('blur',disattiva);
    svg.addEventListener('keydown',function(ev){
      var k=ev.key,cur=att<0?iniziale():att;
      if(k==='ArrowRight'){ev.preventDefault();sposta(cur+1);}
      else if(k==='ArrowLeft'){ev.preventDefault();sposta(cur-1);}
      else if(k==='Home'){ev.preventDefault();sposta(0);}
      else if(k==='End'){ev.preventDefault();sposta(n-1);}
      else if(k==='Escape'){if(TIP&&TIP.classList.contains('on')){ev.stopPropagation();disattiva();}}
      else if((k==='Enter'||k===' ')&&att>=0&&cliccaSu(att)){ev.preventDefault();o.onClick(att);}
    });
    box.textContent='';box.appendChild(svg);
  }
  function misura(w){w=Math.round(w);if(w<120||w===W)return;W=w;costruisci();}
  if(window.ResizeObserver){var ro=new ResizeObserver(function(es){misura(es[0].contentRect.width);});ro.observe(box);}
  else{W=720;costruisci();}
  return radice;
}

// ---------------------------------------------------------------- fatturato per mese: anni a confronto e stima
var MESI_C=['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];
var MESI_L=['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno','Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
function anniVisibili(f){return f.anni.filter(function(a){return a.anno===f.anno||a.mesi.some(function(v){return v>0;});});}
/**
 * f = fatturato del cruscotto: anni [{anno, mesi:[12]}], mese_corrente (1-12), stima [mesi dal corrente a dicembre] o null.
 * Anno corrente in ch1 con area (il mese in corso è un punto vuoto), anno precedente ch2, gli altri ch6, stima tratteggiata.
 * H = altezza del disegno; legendaIn = nodo che riceve la legenda (opzionale); opz? = {onClick(i) (indice del mese), idBase (per ricordare le serie accese),
 * stima:false (senza la serie tratteggiata), selezionato (indice del mese evidenziato), cliccabile(i) (false per i mesi senza clic), invito (testo del tooltip)}.
 */
function lineeAnni(f,H,legendaIn,opz){
  opz=opz||{};
  var anni=anniVisibili(f),m=f.mese_corrente,serie=[];
  anni.slice().reverse().forEach(function(a){
    var cur=a.anno===f.anno;
    serie.push({chiave:'a'+a.anno,nome:String(a.anno),classe:cur?'ch1':a.anno===f.anno-1?'ch2':'ch6',area:cur,parziale:cur?m-1:undefined,
      valori:a.mesi.map(function(v,i){return cur&&i>m-1?null:v;}),confronta:'a'+(a.anno-1)});
  });
  if(f.stima&&opz.stima!==false){
    var val=MESI_C.map(function(){return null;});
    f.stima.forEach(function(v,k){if(m-1+k<12)val[m-1+k]=v;});
    serie.push({chiave:'stima',nome:'Stima',classe:'ch1',tratteggio:true,collega:'a'+f.anno,valori:val,confronta:'a'+(f.anno-1)});
  }
  return lineChart({serie:serie,x:MESI_C,titoli:MESI_L,fmt:euro,fmtTip:euro2,altezza:H,idBase:opz.idBase||'fatt',legendaIn:legendaIn,titolo:'Fatturato per mese',onClick:opz.onClick,cliccabile:opz.cliccabile,invito:opz.invito,selezionato:opz.selezionato,
    vuoto:{titolo:'Nessuna fattura registrata',sotto:'Il grafico compare quando ci sono fatture non annullate.',icona:'euro'}});
}
/** Serie nel tempo da punti [{periodo, ...}]: la prima serie ha l'area. serie = [{chiave, nome, classe}]. */
function lineePunti(punti,serie,fmt,idBase,titolo){
  return lineChart({serie:serie.map(function(s,k){return {chiave:s.chiave,nome:s.nome,classe:s.classe,area:k===0,valori:punti.map(function(p){return p[s.chiave]||0;})};}),
    x:punti.map(function(p){return etichettaPeriodo(p.periodo);}),titoli:punti.map(function(p){return titoloPeriodo(p.periodo);}),fmt:fmt,fmtTip:fmt,altezza:220,idBase:idBase,titolo:titolo});
}

// ---------------------------------------------------------------- minigrafico, ciambella, anello
/** Minigrafico per le card dei numeri. */
function spark(valori,colore){
  var W=160,H=34,max=Math.max.apply(null,valori.concat([1])),n=valori.length;
  if(n<2)return E('div',{class:'spk'});
  var pt=valori.map(function(v,i){return [i*(W/(n-1)),H-3-(H-8)*(v/max)];});
  var svg=S2('svg',{'class':'spk',viewBox:'0 0 '+W+' '+H,preserveAspectRatio:'none','aria-hidden':'true'});
  var id='gs'+(++GSEQ);
  var defs=S2('defs');var lg=S2('linearGradient',{id:id,x1:0,y1:0,x2:0,y2:1});lg.appendChild(S2('stop',{offset:'0%','stop-color':colore||'var(--ch1)','stop-opacity':'.22'}));lg.appendChild(S2('stop',{offset:'100%','stop-color':colore||'var(--ch1)','stop-opacity':'0'}));defs.appendChild(lg);svg.appendChild(defs);
  var d=curva(pt);
  svg.appendChild(S2('path',{'class':'ar',d:d+' L'+W+','+H+' L0,'+H+' Z',fill:'url(#'+id+')'}));
  var l=S2('path',{'class':'l',d:d,stroke:colore||'var(--ch1)','stroke-width':2,fill:'none','stroke-linecap':'round','stroke-linejoin':'round','vector-effect':'non-scaling-stroke'});
  l.style.setProperty('--len',lunghezza(pt));svg.appendChild(l);
  return svg;
}
var DONUT_COL=['ch1','ch3','ch4','ch2','ch5','ch6'];
/**
 * Ciambella interattiva con legenda: o.voci = [{voce, n}], o.centro = testo sotto il totale, o.mappa = {voce: nome},
 * o.onClick(voce) = clic su arco o legenda (opzionale): con onClick gli archi si raggiungono da tastiera (Tab, frecce per spostarsi, Invio per aprire)
 * e il tooltip invita a cliccare (o.invito, predefinito "Clic per aprire"); o.nota(voce) = testo opzionale in più nel tooltip di quella voce.
 * Con il fuoco da tastiera l'arco ha un anello del colore accent e il tooltip sta sopra la ciambella, senza coprire la legenda.
 */
function donut(o){
  var voci=o.voci||[],mappa=o.mappa,tot=voci.reduce(function(s,r){return s+r.n;},0);
  if(!voci.length||!tot)return vuoto('Nessun dato','','report');
  function nome(r){return mappa&&mappa[r.voce]?mappa[r.voce]:r.voce;}
  var apri=Boolean(o.onClick),inv=o.invito||'Clic per aprire';
  var R=44,C=2*Math.PI*R,mostrate=voci.slice(0,6),arcs=[],voc=[],svg=S2('svg',{viewBox:'0 0 120 120',role:apri?'group':'img','aria-label':(o.centro||'Distribuzione')+': '+mostrate.map(function(r){return nome(r)+' '+r.n;}).join(', ')});
  svg.appendChild(S2('circle',{cx:60,cy:60,r:R,fill:'none','stroke-width':14,stroke:'var(--gryS)'}));
  function perc(r){return Math.round(r.n/tot*100)+'%';}
  function attiva(i){arcs.forEach(function(a,j){a.setAttribute('stroke-width',j===i?18:14);a.setAttribute('opacity',j===i?1:0.35);});voc.forEach(function(v,j){v.classList.toggle('on',j===i);});}
  function disattiva(ritarda){arcs.forEach(function(a){a.setAttribute('stroke-width',14);a.setAttribute('opacity',1);});voc.forEach(function(v){v.classList.remove('on');});if(ritarda===true)tipRilascia();else tipNascondi();}
  var off=0;
  mostrate.forEach(function(r,i){
    var len=C*(r.n/tot);
    var c=S2('circle',{'class':'arc c'+i,cx:60,cy:60,r:R,fill:'none','stroke-width':14,'stroke-dasharray':Math.max(len-1.5,0.5)+' '+C,'stroke-dashoffset':-off,transform:'rotate(-90 60 60)'});
    var anello2=null;
    if(apri){
      anello2=S2('circle',{'class':'foc',cx:60,cy:60,r:R,fill:'none','stroke-width':22,stroke:'var(--ink)','stroke-dasharray':Math.max(len-1.5,0.5)+' '+C,'stroke-dashoffset':-off,transform:'rotate(-90 60 60)',visibility:'hidden','pointer-events':'none'});
      svg.appendChild(anello2);
    }
    var nota=o.nota?o.nota(r):null;
    function contenuto(){return {titolo:'',righe:[{classe:DONUT_COL[i],nome:nome(r),valore:num(r.n)+' · '+perc(r)}],nota:nota,invito:apri?inv:null,invitoTesto:'Invio per aprire'};}
    function tip(ev){attiva(i);tipMostra(contenuto(),ev.clientX,ev.clientY);}
    c.addEventListener('pointerenter',tip);c.addEventListener('pointermove',tip);c.addEventListener('pointerleave',function(){disattiva(true);});
    if(apri){
      c.setAttribute('data-clic','1');c.setAttribute('role','button');c.setAttribute('tabindex',i===0?'0':'-1');
      c.setAttribute('aria-label',nome(r)+', '+num(r.n)+', '+perc(r)+'. '+(nota?nota+'. ':'')+'Invio per aprire');
      c.addEventListener('click',function(){o.onClick(r);});
      // da tastiera: anello scuro (var(--ink): l'accent confonderebbe la prima fetta, dello stesso blu) attorno all'arco (solo con :focus-visible) e tooltip
      // sopra l'intero widget, o sotto se sopra non c'e' posto: non copre il titolo ne' la legenda
      c.addEventListener('focus',function(){
        attiva(i);
        if(anello2&&c.matches(':focus-visible'))anello2.setAttribute('visibility','visible');
        var wgt=svg.closest&&svg.closest('.wg,.es-card');
        tipMostra(contenuto(),0,0,(wgt||svg).getBoundingClientRect());
      });
      c.addEventListener('blur',function(){if(anello2)anello2.setAttribute('visibility','hidden');disattiva();});
      c.addEventListener('keydown',function(ev){
        var k=ev.key;
        if(k==='Enter'||k===' '){ev.preventDefault();o.onClick(r);return;}
        if(k==='Escape'){if(TIP&&TIP.classList.contains('on')){ev.stopPropagation();disattiva();}return;}
        var j=k==='ArrowRight'||k==='ArrowDown'?(i+1)%arcs.length:k==='ArrowLeft'||k==='ArrowUp'?(i+arcs.length-1)%arcs.length:k==='Home'?0:k==='End'?arcs.length-1:-1;
        if(j<0)return;
        ev.preventDefault();
        arcs.forEach(function(a,n){a.setAttribute('tabindex',n===j?'0':'-1');});
        arcs[j].focus();
      });
    }
    arcs.push(c);svg.appendChild(c);off+=len;
  });
  svg.appendChild(S2('text',{'class':'t',x:60,y:62,'text-anchor':'middle'},num(tot)));
  svg.appendChild(S2('text',{'class':'u',x:60,y:78,'text-anchor':'middle'},o.centro||''));
  var leg=E('div',{class:'lg-l',role:'group','aria-label':'Legenda'});
  mostrate.forEach(function(r,i){
    var cont=[E('i'),nome(r),E('b',{text:num(r.n)})];
    var v=o.onClick?E('button',{type:'button',class:'c'+i,'aria-label':nome(r)+', '+num(r.n)+', '+perc(r),on:{click:function(){o.onClick(r);}}},cont):E('div',{class:'c'+i},cont);
    v.addEventListener('pointerenter',function(){attiva(i);});v.addEventListener('pointerleave',function(){disattiva(true);});
    v.addEventListener('focus',function(){attiva(i);});v.addEventListener('blur',disattiva);
    voc.push(v);leg.appendChild(v);
  });
  leg.addEventListener('keydown',function(ev){
    if(ev.key!=='ArrowDown'&&ev.key!=='ArrowUp')return;
    var i=voc.indexOf(document.activeElement);if(i<0)return;
    ev.preventDefault();
    var j=ev.key==='ArrowDown'?Math.min(voc.length-1,i+1):Math.max(0,i-1);
    if(voc[j].focus)voc[j].focus();
  });
  return E('div',{class:'donut'},[svg,leg]);
}
/** Anello per una percentuale (svg). */
function anello(pct){
  var R=42,C=2*Math.PI*R;
  var svg=S2('svg',{viewBox:'0 0 100 100',role:'img','aria-label':'Percentuale'});
  svg.appendChild(S2('circle',{'class':'bg',cx:50,cy:50,r:R,fill:'none','stroke-width':9}));
  svg.appendChild(S2('circle',{'class':'fg arc',cx:50,cy:50,r:R,fill:'none','stroke-width':9,'stroke-linecap':pct>0?'round':'butt','stroke-dasharray':(pct==null?0:C*pct/100)+' '+C,transform:'rotate(-90 50 50)'}));
  svg.appendChild(S2('text',{x:50,y:58,'text-anchor':'middle','font-size':24,'font-weight':600,fill:'var(--ink)','font-family':'inherit'},pct==null?'–':pct+'%'));
  return svg;
}
`;

// Nucleo della pagina: helper per costruire il DOM (nessun innerHTML con dati), rete, formati, tema, componenti (popover, filtri a chip, avatar,
// priorità, stato), barra laterale, barra in alto, palette comandi (Cmd/Ctrl+K), scorciatoie e rotte.
// Regola per chi modifica: niente backtick né "${" (è String.raw). I testi che arrivano dai dati entrano solo come nodi di testo (E, T).
import { ICONE_JS } from './icone.js';

export const NUCLEO = `var ICONE=JSON.parse(${JSON.stringify(ICONE_JS)});\n` + String.raw`
Object.keys(ICONE).forEach(function(k){ICONE[k]=ICONE[k].replace(/>\s+</g,'><').trim();});
ICONE.inbox=ICONE.ticket;
// circle-help (Lucide, ISC; path da lucide-static 1.86.0): non e' nel sottoinsieme di 68 icone generato in icone.ts, serve ai "Come risolvere" della coda di Oggi
ICONE.aiuto='<circle cx="12" cy="12" r="10"/><path d="M9 9.5a3 2.5 0 016 0c0 2-2 2-3 3.5"/><path d="M12 17h.01"/>';
// minimize-2 (Lucide, ISC): esce dallo schermo intero del pannello di espansione di Oggi
ICONE.riduci='<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" x2="21" y1="10" y2="3"/><line x1="3" x2="10" y1="21" y2="14"/>';
var $=function(s,r){return (r||document).querySelector(s);};
var $$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));};
function T(s){return document.createTextNode(String(s==null?'':s));}
function add(n,k){
  if(k==null||k===false)return;
  if(Array.isArray(k)){k.forEach(function(x){add(n,x);});return;}
  n.appendChild(k.nodeType?k:T(k));
}
/** Crea un elemento. a: class, id, text, on:{evento:fn}, value, tasto:'link'|'button' (rende operabile da tastiera un blocco cliccabile), qualunque attributo; true = attributo senza valore, false/null = niente. */
function E(tag,a,kids){
  var n=document.createElement(tag);
  if(a)Object.keys(a).forEach(function(k){
    var v=a[k];
    if(v==null||v===false)return;
    if(k==='class')n.className=v;
    else if(k==='text')n.textContent=v;
    else if(k==='on')Object.keys(v).forEach(function(ev){n.addEventListener(ev,v[ev]);});
    else if(k==='value')n.value=v;
    else if(k==='tasto'){ // blocco cliccabile non nativo: raggiungibile con Tab e azionabile con Invio (e Spazio se e' un pulsante)
      n.setAttribute('tabindex','0');n.setAttribute('role',v);
      n.addEventListener('keydown',function(ev){if(ev.target===n&&(ev.key==='Enter'||(v==='button'&&ev.key===' '))){ev.preventDefault();n.click();}});
    }
    else n.setAttribute(k,v===true?'':v);
  });
  add(n,kids);
  return n;
}
/** Icona Lucide (solo dall'elenco incorporato, mai dai dati). dim: 's' piccola, 'l' grande. */
function I(n,dim){var s=document.createElement('span');s.innerHTML='<svg class="i'+(dim?' '+dim:'')+'" viewBox="0 0 24 24" aria-hidden="true">'+(ICONE[n]||'')+'</svg>';return s.firstChild;}
var RIDOTTO=false;try{RIDOTTO=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){}
// la preferenza puo' cambiare mentre la pagina e' aperta: le animazioni nuove la rispettano subito
try{var mqRidotto=window.matchMedia('(prefers-reduced-motion: reduce)');if(mqRidotto.addEventListener)mqRidotto.addEventListener('change',function(ev){RIDOTTO=ev.matches;});}catch(e){}
// ultimo dispositivo usato (tastiera o puntatore): i menu aperti da tastiera portano il fuoco sulla prima voce, quelli aperti con il mouse no
var DA_TASTIERA=false;
document.addEventListener('keydown',function(ev){if(ev.key==='Tab'||ev.key==='Enter'||ev.key===' '||ev.key.indexOf('Arrow')===0)DA_TASTIERA=true;},true);
document.addEventListener('pointerdown',function(){DA_TASTIERA=false;},true);

// ---------------------------------------------------------------- preferenze (solo di questo browser) e tema
function pref(k,def){try{var v=localStorage.getItem('portale.'+k);return v==null?def:v;}catch(e){return def;}}
function setPref(k,v){try{localStorage.setItem('portale.'+k,v);}catch(e){}}
/** Le scorciatoie a un solo tasto (j k a x c r e f z / ? 0-4) sono accese salvo scelta contraria dell'utente. */
function scorciatoieAttive(){return pref('scorciatoie','si')!=='no';}
function applicaTema(){
  var t=pref('tema','auto'),d=pref('densita','comoda'),l=pref('lato','largo');
  var h=document.documentElement;
  h.setAttribute('data-tema',t==='chiaro'||t==='scuro'?t:'auto');
  h.setAttribute('data-densita',d==='compatta'?'compatta':'comoda');
  h.setAttribute('data-lato',l==='stretto'?'stretto':'largo');
}
applicaTema();

// ---------------------------------------------------------------- stato
var PAG=40;
var S={me:null,opz:null,utenti:[],piani:{per_business:{},predefiniti:{},business:[]},business:pref('business',''),risposte:null,badge:{},tasti:null,viste:[],t:{vista:'da_prendere'},c:{},f:{anno:String(new Date().getFullYear())},o:{},a:{},oggi:{filtro:null,cl:'clienti'},oggiVivo:false};
var ST={bozza:'Bozza',aperto:'Da prendere',in_lavorazione:'In lavorazione',in_attesa_cliente:'In attesa cliente',risolto:'Risolto',chiuso:'Chiuso'};
var STT={bozza:'',aperto:'blu',in_lavorazione:'blu',in_attesa_cliente:'ambra',risolto:'verde',chiuso:''};
var PR={urgente:'Urgente',alta:'Alta',normale:'Normale',bassa:'Bassa'};
/* Stati mostrati dei documenti (#197): gli stessi gruppi di src/stato-gruppi.ts, nell'ordine delle pillole. */
var DOCST={bozza:'Bozza',da_pagare:'Da pagare',pagato:'Pagato',completo:'Completo',annullato:'Annullato'};
var APERTI='aperto,in_lavorazione,in_attesa_cliente';
function puo(n){return Boolean(S.me&&S.me.permessi&&S.me.permessi[n]);}
function bz(){return S.business||undefined;}
function io(){return S.me.email||S.me.nome;}

// ---------------------------------------------------------------- rete
/**
 * opz.senzaLogin: su 401 non porta al login né apre il popup, lancia un errore con status 401 (aggiornamento automatico di Oggi e popup dell'OTP);
 * opz.timeoutMs: interrompe la richiesta dopo quel tempo; opz.sfondo: richiesta di contorno (conteggi, avvisi), che con l'OTP scaduto fallisce in
 * silenzio senza aprire il popup.
 * Con l'OTP scaduto (401 rifai_login) la richiesta apre il popup e, a codice accettato, riparte UNA volta: il servizio l'aveva rifiutata prima di
 * fare qualunque cosa. Con la sessione finita (401 senza rifai_login) e la pagina già avviata succede lo stesso, anche per le richieste di contorno:
 * la pagina non si lascia. Solo al primo caricamento si va al login. Il corpo resta solo in questa memoria.
 * Una scrittura (non GET) rimasta in attesa più di 15 minuti dall'apertura del popup non riparte da sola (prudenza sulla numerazione).
 */
function chiama(metodo,path,body,opz){
  var o={method:metodo,credentials:'same-origin',headers:{Accept:'application/json'}};
  if(metodo!=='GET')o.headers['X-Richiesta']='portale';
  if(body!==undefined){o.headers['Content-Type']='application/json';o.body=JSON.stringify(body);}
  /* Apre il popup per questa richiesta: vero = ripartire, falso = rinuncia, errore = scrittura aspettata troppo (i dati restano in pagina). */
  function attendi(dati){
    var p=riautentica(dati);
    return p.then(function(ok){
      if(ok&&metodo!=='GET'&&p.dal&&Date.now()-p.dal>15*60*1000){
        var t=new Error('È passato troppo tempo: ripeti l’operazione.');t.status=401;t.annullataOtp=true;avviso(t.message,true);throw t;
      }
      return ok;
    });
  }
  function manda(ripresa){
    var ta=0;
    if(opz&&opz.timeoutMs&&window.AbortController){var ac=new AbortController();o.signal=ac.signal;ta=setTimeout(function(){ac.abort();},opz.timeoutMs);}
    function fin(){if(ta){clearTimeout(ta);ta=0;}} // il timer dell'interruzione non resta mai in giro
    return fetch('/dashboard/api'+path,o).then(function(r){
      if(r.status===401){
        fin();
        if(opz&&opz.senzaLogin){
          // OTP scaduto (#112): l'errore porta i dati e il segno otp, così chi aggiorna in silenzio (Oggi) sa che serve l'OTP e non un nuovo accesso.
          return r.json().catch(function(){return {};}).then(function(j){var e401=new Error('sessione scaduta');e401.status=401;if(j&&j.rifai_login){e401.dati=j;e401.otp=Boolean(j.otp_richiesto);}throw e401;});
        }
        // 401 con rifai_login: la sessione c'e' ma serve l'OTP (o un accesso recente, #58 D11). Senza: sessione scaduta o assente.
        return r.json().catch(function(){return {};}).then(function(j){
          if(!j||!j.rifai_login){
            if(!S.me){location.href='/dashboard/login';throw new Error('sessione scaduta');}
            var fine=new Error('sessione scaduta');fine.status=401;
            if(ripresa)throw fine;
            return attendi({sessione_finita:true}).then(function(ok){if(ok)return manda(true);throw fine;});
          }
          var er=new Error(j.errore||'Conferma di nuovo l’accesso');er.status=401;
          if(ripresa)throw er; // rifiutata anche dopo il codice: si mostra l'errore, niente giri a vuoto
          if(opz&&opz.sfondo){er.dati=j;throw er;}
          return attendi(j).then(function(ok){
            if(ok)return manda(true);
            var no=new Error('Serve il codice OTP: azione non eseguita.');no.status=401;no.annullataOtp=true;throw no;
          });
        });
      }
      return r.json().catch(function(){return {};}).then(function(j){fin();if(!r.ok){var e=new Error(j.errore||('errore '+r.status));e.dati=j;e.status=r.status;throw e;}return j;});
    },function(e){fin();throw e;});
  }
  return manda(false);
}
function qs(p){var q=new URLSearchParams();Object.keys(p||{}).forEach(function(k){if(p[k]!==''&&p[k]!=null&&p[k]!==false)q.set(k,p[k]);});var s=q.toString();return s?'?'+s:'';}
function api(path,p,opz){return chiama('GET',path+qs(p),undefined,opz);}
/** Esportazioni: passano dalla sessione (scaricaSicuro) così, se l'OTP e' scaduto (#112), si apre la riautenticazione invece di una pagina d'errore. Il nome del file e' quello del servizio. */
function scarica(path,p){return scaricaSicuro(path,p).catch(fallita);}
/** Scarica un file con la sessione; su 401 (OTP scaduto o sessione finita) apre il popup e riparte una volta, invece di mostrare una pagina d'errore: va usato per i CSV delle azioni sensibili. Gli altri usano scarica. */
function scaricaSicuro(path,p,nomeFile){
  var o={method:'GET',credentials:'same-origin',headers:{Accept:'application/json'}};
  function manda(ripresa){
    return fetch('/dashboard/api'+path+qs(p),o).then(function(r){
      if(r.ok){
        return r.blob().then(function(b){
          var cd=r.headers&&r.headers.get?r.headers.get('Content-Disposition'):null,mn=cd&&/filename="([A-Za-z0-9._-]{1,80})"/.exec(cd);
          var u=URL.createObjectURL(b),a=E('a',{href:u,download:nomeFile||(mn&&mn[1])||'esportazione.csv'});
          document.body.appendChild(a);a.click();document.body.removeChild(a);
          setTimeout(function(){URL.revokeObjectURL(u);},1000);
        });
      }
      return r.json().catch(function(){return {};}).then(function(j){
        var e=new Error((j&&j.errore)||('errore '+r.status));e.dati=j;e.status=r.status;
        if(r.status===401){
          if(!j||!j.rifai_login){
            e.message='sessione scaduta';e.dati=undefined;
            if(!S.me){location.href='/dashboard/login';throw e;}
            if(!ripresa)return riautentica({sessione_finita:true}).then(function(ok){if(ok)return manda(true);throw e;});
            throw e;
          }
          if(!ripresa)return riautentica(j).then(function(ok){
            if(ok)return manda(true);
            e.dati=undefined;e.message='Serve il codice OTP: azione non eseguita.';throw e;
          });
          e.dati=undefined;
        }
        throw e;
      });
    });
  }
  return manda(false);
}
/** OTP scaduto, accesso non recente o sessione finita: apre il popup (otp.ts). Vero se l'accesso è rinnovato, falso se si rinuncia. */
function riautentica(dati){return otp_chiedi(dati);}

// ---------------------------------------------------------------- formati
var nf=new Intl.NumberFormat('it-IT');
var ef=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR',maximumFractionDigits:0});
var ef2=new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
function num(v){return v==null?'-':nf.format(v);}
function euro(v){return v==null?'-':ef.format(v);}
function euro2(v){return v==null?'-':ef2.format(v);}
function pc(v){return v==null?'-':v+'%';}
function ore(h){if(h==null)return '–';if(h<1)return Math.round(h*60)+' min';if(h<48)return (Math.round(h*10)/10)+' h';return (Math.round(h/24*10)/10)+' g';}
function data(iso){if(!iso)return '-';return new Date(iso).toLocaleString('it-IT',{timeZone:'Europe/Rome',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});}
function giorno(iso){if(!iso)return '-';return new Date(iso).toLocaleDateString('it-IT',{timeZone:'Europe/Rome'});}
function durata(ms){var m=Math.round(Math.abs(ms)/60000);if(m<1)return 'meno di 1 min';if(m<60)return m+' min';var h=Math.floor(m/60);if(h<48)return h+' h'+(h<10&&m%60?' '+(m%60)+' min':'');return Math.round(h/24)+' g';}
function fa(iso){if(!iso)return '';var ms=Date.now()-new Date(iso).getTime();return ms<0?'tra '+durata(ms):durata(ms)+' fa';}
function iniziali(s){var p=String(s||'?').replace(/@.*/,'').split(/[\s._-]+/).filter(Boolean);return ((p[0]||'?')[0]+(p[1]?p[1][0]:'')).toUpperCase();}
function enc(s){return encodeURIComponent(s);}
function hashN(s){var h=0;s=String(s||'');for(var i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))|0;return Math.abs(h)%8;}
/** Fa "salire" un numero fino al valore finale (se l'utente non ha chiesto meno movimento e se la pagina non si sta aggiornando in silenzio: S.silenzio). */
function contaSu(el,fine,fmt){
  fmt=fmt||num;
  if(RIDOTTO||S.silenzio||!window.requestAnimationFrame||!(fine>0)){el.textContent=fmt(fine);return;}
  var t0=null,d=600;
  function passo(t){if(t0===null)t0=t;var p=Math.min((t-t0)/d,1),e=1-Math.pow(1-p,3);el.textContent=fmt(Math.round(fine*e));if(p<1)requestAnimationFrame(passo);else el.textContent=fmt(fine);}
  requestAnimationFrame(passo);
}

/** Stato SLA di un ticket: prossima scadenza con il tempo che manca (o scaduta da). */
/** Il ticket è stato preso in carico: dal servizio (preso_in_carico, ticket in ClickUp) o, per i dati con la data, prima_risposta_il. */
function presoInCarico(t){return t.preso_in_carico!==undefined?Boolean(t.preso_in_carico):Boolean(t.prima_risposta_il);}
function statoSla(t){
  if(t.stato==='risolto'||t.stato==='chiuso')return null;
  if(t.stato==='bozza')return {testo:'Bozza: lo SLA non è partito',tono:'',corto:'bozza'};
  var prossima=presoInCarico(t)?t.scade_risoluzione:t.scade_prima_risposta;
  var tipo=presoInCarico(t)?'risoluzione':'risposta';
  if(!prossima)return t.piano_sla==='nessuno'?{testo:'Senza SLA',tono:'',corto:'senza SLA'}:null;
  var ms=new Date(prossima).getTime()-Date.now();
  if(ms<0)return {testo:'Scaduta da '+durata(ms)+' ('+tipo+')',tono:'rosso',corto:'scaduta '+durata(ms)};
  return {testo:(tipo==='risposta'?'Rispondere entro ':'Risolvere entro ')+durata(ms),tono:ms<4*3600e3?'ambra':'',corto:durata(ms)};
}

// ---------------------------------------------------------------- componenti piccoli
function tag(t,tono){return E('span',{class:'tag'+(tono?' '+tono:''),text:t});}
function stDot(st){return E('span',{class:'dot '+(STT[st]||''),text:ST[st]||st});}
function prio(p){
  var n={urgente:3,alta:3,normale:2,bassa:1}[p]||2,NS='http://www.w3.org/2000/svg';
  var s=document.createElementNS(NS,'svg');s.setAttribute('viewBox','0 0 14 14');s.setAttribute('aria-hidden','true');
  [[1,8,3],[5.5,5,6],[10,1,12]].forEach(function(b,i){var r=document.createElementNS(NS,'rect');r.setAttribute('x',b[0]);r.setAttribute('y',14-b[2]);r.setAttribute('width',3);r.setAttribute('height',b[2]);r.setAttribute('rx',1);r.setAttribute('class',i<n?'o':'a');s.appendChild(r);});
  return E('span',{class:'pr '+p,title:'Priorità '+(PR[p]||p).toLowerCase()},[s,PR[p]||p]);
}
/** Colore scelto per un'attività in Impostazioni > Business (S.opz.colori_business, da /filtri): solo un esadecimale #rrggbb valido, altrimenti null (colore automatico). */
var COLORE_BZ=/^#[0-9a-fA-F]{6}$/;
function coloreBiz(nome){
  var m=S.opz&&S.opz.colori_business;
  if(!nome||!m||typeof m!=='object'||!Object.prototype.hasOwnProperty.call(m,nome))return null;
  var c=m[nome];
  return typeof c==='string'&&COLORE_BZ.test(c)?c:null;
}
/**
 * Nome visibile di un'attività (#73, #159): l'id dello spazio ClickUp si traduce nel nome letto da ClickUp (S.opz.nomi_business, da /filtri, /piani-sla e /impostazioni/business).
 * Senza nome (ClickUp non disponibile, locale, attività nuova) resta l'id. Solo per il TESTO visibile, title e aria-label: colori, filtri, valori dei select e chiavi restano sull'id.
 */
function nomeBiz(id){
  var m=S.opz&&S.opz.nomi_business;
  if(id==null||id==='')return '';
  var n=m&&typeof m==='object'&&Object.prototype.hasOwnProperty.call(m,id)?m[id]:null;
  if(typeof n==='string'&&n!=='')return n;
  // Senza nome resta l'id dello spazio; qualunque altra cosa è un'etichetta vecchia e non si mostra (#187).
  return /^[0-9]+$/.test(String(id))?String(id):'Da verificare';
}
/** Attività di un documento: il servizio manda null quando non è nella tabella delle attività. */
function bizDoc(id){return id?nomeBiz(id):'Da verificare';}
/** Aggiunge nomi {id: nome} alla mappa del portale (le risposte di più rotte si uniscono; un id già noto non si perde). */
function uniNomiBiz(nuovi){
  if(!nuovi||typeof nuovi!=='object')return;
  if(!S.opz)S.opz={};
  if(!S.opz.nomi_business||typeof S.opz.nomi_business!=='object')S.opz.nomi_business={};
  Object.keys(nuovi).forEach(function(k){if(typeof nuovi[k]==='string'&&nuovi[k]!=='')S.opz.nomi_business[k]=nuovi[k];});
}
/** Pallino colorato che identifica un'attività: il colore scelto in Impostazioni (cerchio SVG con fill) oppure, se manca o non è valido, quello automatico che deriva dal nome (stabile). */
/** Il nome dell'attivita' e' sempre scritto accanto (o in un .sr): il pallino e' solo decorativo per i lettori di schermo. Il contorno (stroke con currentColor) tiene il contrasto non testuale anche sul fondo scuro. */
function puntoBiz(id){
  if(!id)return null;
  var nome=nomeBiz(id);
  var c=coloreBiz(id);
  if(!c)return E('i',{class:'bz c'+hashN(id),title:nome,'aria-hidden':'true'});
  var s=S2('svg',{class:'bz bzs',width:8,height:8,viewBox:'0 0 8 8','aria-hidden':'true',focusable:'false'});
  s.appendChild(S2('title',{},nome));
  s.appendChild(S2('circle',{cx:4,cy:4,r:3.5,fill:c,stroke:'currentColor','stroke-width':1,'stroke-opacity':0.4}));
  return s;
}
/** Avatar: decorativo (aria-hidden), il nome e' sempre scritto accanto; solo con soloAvatar=true e' un'immagine col nome (avatar da solo). */
function av(nome,dim,soloAvatar){
  var a=soloAvatar?{role:'img','aria-label':nome||'Non assegnato'}:{'aria-hidden':'true'};
  if(!nome)return E('span',Object.assign({class:'av vuoto'+(dim?' '+dim:''),title:'Non assegnato'},a),I('utente','s'));
  return E('span',Object.assign({class:'av c'+hashN(nome)+(dim?' '+dim:''),title:nome,text:iniziali(nome)},a));
}
function vuoto(titolo,sotto,icona){return E('div',{class:'empty'},[E('div',{class:'ill'},I(icona||'inbox','l')),titolo?E('b',{text:titolo}):null,sotto?E('p',{text:sotto}):null]);}
var NOMI_ICONE={chiudi:'Chiudi',scarica:'Scarica',piu:'Aggiungi',altro:'Altre azioni',cerca:'Cerca',modifica:'Modifica',elimina:'Elimina',copia:'Copia',apri:'Apri',filtri:'Filtri',riapri:'Riapri',fatto:'Fatto'};
/** Pulsante; senza testo (solo icona) il nome accessibile e' il 5° parametro, altrimenti quello generico dell'icona. */
function btn(testo,fn,cls,icona,nome){var n=testo?null:(nome||NOMI_ICONE[icona]||icona||null);return E('button',{class:'btn '+(cls||''),type:'button',title:n,'aria-label':n,on:{click:fn}},[icona?I(icona,'s'):null,testo]);}
function campo(testo,ctrl,cls){return E('label',{class:'f'+(cls?' '+cls:'')},[testo,ctrl]);}
function inp(id,v,tipo,extra){var a={type:tipo||'text',value:v==null?'':v};if(id)a.id=id;if(extra)Object.keys(extra).forEach(function(k){a[k]=extra[k];});return E('input',a);}
function sel(id,opz,corrente,tutte){
  var s=E('select',{id:id});
  if(tutte!=null)s.appendChild(E('option',{value:'',text:tutte}));
  opz.forEach(function(o){var v=Array.isArray(o)?o[0]:o,l=Array.isArray(o)?o[1]:o;var op=E('option',{value:v,text:l});if(String(v)===String(corrente==null?'':corrente))op.setAttribute('selected','');s.appendChild(op);});
  return s;
}
function val(id){var e=$('#'+id);return e?e.value.trim():'';}
function spunta(id){var e=$('#'+id);return Boolean(e&&e.checked);}
function utentiOpz(){return S.utenti.map(function(u){return [u.sub,u.sub];});}
function pianiDi(bs){var v=[];(bs||[]).forEach(function(b){((S.piani.per_business||{})[b]||[]).forEach(function(x){if(v.indexOf(x)<0)v.push(x);});});return v;}
function pianiOpz(bs,conStandard){
  var o=[];if(conStandard)o.push(['','Standard dell’attività']);
  pianiDi(bs).forEach(function(x){o.push([x,x==='nessuno'?'Nessun SLA (best effort)':'Piano '+x]);});
  return o;
}
function nomePiano(p){return !p?'standard':p==='nessuno'?'nessun SLA':p;}

// ---------------------------------------------------------------- popover e filtri a chip
var popAperto=null;
/** Chiude il popover aperto; se il fuoco era dentro e il popover sa dove riportarlo (rendiFuoco), ce lo riporta. */
function chiudiPop(){
  if(!popAperto)return;
  var p=popAperto,dentro=p.contains(document.activeElement);
  if(p.parentNode)p.parentNode.removeChild(p);
  popAperto=null;
  if(p.ancora)p.ancora.setAttribute('aria-expanded','false');
  if(dentro&&p.rendiFuoco)p.rendiFuoco();
}
/** Voci di un menu raggiungibili (non nascoste), nell'ordine in cui compaiono. */
function vociDelMenu(p){return $$('[role=menuitem]',p);}
/**
 * Menu agganciato a un pulsante (ancora): aria-expanded sul pulsante; aperto da tastiera porta il fuoco sulla prima voce; frecce su e giu, Home e Fine
 * scorrono le voci; Esc (nucleo) e Tab chiudono e riportano il fuoco sul pulsante. Chi vuole un altro ritorno del fuoco imposta p.rendiFuoco dopo la chiamata.
 */
function popover(ancora,contenuto,opz){
  chiudiPop();opz=opz||{};
  var p=E('div',{class:'pop'},contenuto);document.body.appendChild(p);
  var isMenu=!!$('[role=menuitem]',p);p.setAttribute('role',isMenu?'menu':'dialog');
  var r=ancora.getBoundingClientRect(),w=p.offsetWidth,h=p.offsetHeight;
  var left=opz.destra?r.right-w:r.left,top=opz.sopra?r.top-h-6:r.bottom+6;
  left=Math.max(8,Math.min(left,window.innerWidth-w-8));if(top+h>window.innerHeight-8&&!opz.sopra)top=Math.max(8,r.top-h-6);
  p.style.left=left+'px';p.style.top=top+'px';
  p.ancora=ancora;
  ancora.setAttribute('aria-expanded','true');
  ancora.setAttribute('aria-haspopup',isMenu?'menu':'dialog');
  p.rendiFuoco=function(){if(p.ancora.isConnected)p.ancora.focus({preventScroll:true});};
  p.addEventListener('keydown',function(ev){
    var k=ev.key,v=vociDelMenu(p),i=v.indexOf(document.activeElement);
    if(k==='Tab'){chiudiPop();return;}
    if(!v.length||(k!=='ArrowDown'&&k!=='ArrowUp'&&k!=='Home'&&k!=='End'))return;
    ev.preventDefault();
    var n=k==='Home'?0:k==='End'?v.length-1:k==='ArrowDown'?(i+1)%v.length:(i<=0?v.length-1:i-1);
    v[n].focus();
  });
  popAperto=p;
  if(DA_TASTIERA){var primo=vociDelMenu(p)[0];if(primo)primo.focus({preventScroll:true});}
  return p;
}
document.addEventListener('mousedown',function(ev){if(popAperto&&!popAperto.contains(ev.target)&&!(ev.target.closest&&ev.target.closest('[data-pop]')))chiudiPop();});
/** Voci di un menu: {testo, icona, hint, on, fn, sep, titolo}. */
function vociMenu(voci){
  return voci.map(function(v){
    if(v.sep)return E('hr');
    if(v.titolo)return E('div',{class:'h cap',text:v.titolo});
    return E('button',{type:'button',class:'pop-i'+(v.on?' on':''),role:'menuitem',on:{click:function(){chiudiPop();if(v.fn)v.fn();}}},[v.punto?puntoBiz(v.punto):v.icona?I(v.icona,'s'):null,v.testo,v.on?E('span',{class:'ck'},I('fatto','s')):null,v.hint?E('span',{class:'hint',text:v.hint}):null]);
  });
}
/** Filtro a chip: etichetta + valore scelto; clic = elenco di opzioni [valore, testo]. */
function fchip(etichetta,opzioni,valore,onChange){
  var cur=opzioni.filter(function(o){return String(o[0])===String(valore==null?'':valore);})[0];
  var b=E('button',{type:'button','data-pop':'1',class:'fchip'+(valore?' on':'')},[valore&&cur?[etichetta+': ',E('span',{class:'vv',text:cur[1]})]:etichetta,I('giu','s')]);
  b.addEventListener('click',function(){
    var voci=[{testo:'Tutti',on:!valore,fn:function(){onChange('');}}].concat(opzioni.map(function(o){return {testo:o[1],on:String(o[0])===String(valore),fn:function(){onChange(o[0]);}};}));
    popover(b,vociMenu(voci));
  });
  return b;
}

/** Chip di un filtro attivo: etichetta, valore e una x per toglierlo (onRimuovi). */
function chipRimovibile(etichetta,valore,onRimuovi){
  return E('button',{type:'button',class:'fchip on rim',title:'Togli il filtro: '+etichetta.toLowerCase(),'aria-label':'Togli il filtro '+etichetta.toLowerCase()+': '+valore,on:{click:onRimuovi}},[etichetta+': ',E('span',{class:'vv',text:valore}),I('chiudi','s')]);
}

// ---------------------------------------------------------------- messaggi, finestre, pannello laterale
var tAvviso=null,annullaAvviso=null,msAvviso=0;
/**
 * Messaggi di stato per i lettori di schermo: due regioni sempre presenti nella pagina (#annuncio, role=status, e #allarme, role=alert), perche' una regione
 * che compare insieme al suo testo spesso non viene letta. Prima si svuota, poi si scrive il testo (il lettore lo rilegge anche se uguale al precedente).
 */
function annuncia(testo,urgente){
  var r=$(urgente?'#allarme':'#annuncio');if(!r)return;
  r.textContent='';
  setTimeout(function(){r.textContent=testo;},50);
}
/** Il toast resta finche' il mouse o il fuoco sono sopra di lui (WCAG 2.2.1): il tempo riparte quando se ne vanno. */
function timerAvviso(ms){
  var a=$('#avviso');clearTimeout(tAvviso);msAvviso=ms;
  tAvviso=setTimeout(function(){a.hidden=true;annullaAvviso=null;},ms);
}
function fermaAvviso(){clearTimeout(tAvviso);}
function riprendiAvviso(){var a=$('#avviso');if(!a.hidden&&!a.contains(document.activeElement))timerAvviso(Math.max(msAvviso,3000));}
function avviso(msg,err){annullaAvviso=null;var a=$('#avviso');a.textContent='';a.appendChild(I(err?'allarme':'ok','s'));a.appendChild(T(msg));a.className=err?'e':'';a.hidden=false;annuncia(msg,Boolean(err));timerAvviso(err?7000:2800);}
/** Avviso con un'azione (di solito Annulla) per ms millisecondi; il tasto z la esegue da tastiera. fn parte una sola volta. */
function avvisoAzione(msg,etichetta,fn,ms){
  var a=$('#avviso');a.textContent='';
  a.appendChild(I('ok','s'));a.appendChild(T(msg));
  var vai0=function(){if(annullaAvviso!==vai0)return;annullaAvviso=null;clearTimeout(tAvviso);a.hidden=true;fn();};
  var tasti=scorciatoieAttive();
  a.appendChild(tasti?E('button',{type:'button',class:'av-az',title:etichetta+' (z)','aria-keyshortcuts':'z',on:{click:vai0}},[etichetta,E('kbd',{text:'Z'})]):E('button',{type:'button',class:'av-az',on:{click:vai0}},etichetta));
  a.className='';a.hidden=false;annullaAvviso=vai0;
  annuncia(tasti?msg+'. Premi Z per annullare.':msg+'. '+etichetta+' è disponibile.',false);
  timerAvviso((ms||6000)*(tasti?1:2));
}
(function(){var a=$('#avviso');a.addEventListener('mouseenter',fermaAvviso);a.addEventListener('mouseleave',riprendiAvviso);a.addEventListener('focusin',fermaAvviso);a.addEventListener('focusout',riprendiAvviso);})();
function fallita(e){
  if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;}
  avviso(e&&e.message?e.message:String(e),true);
}
/** Da dove si e' aperta una finestra (modale, palette, pannello laterale): alla chiusura il fuoco ci ritorna, se quell'elemento c'e' ancora. */
var ORIG={modale:null,palette:null,dettaglio:null};
function ricordaOrigine(k,contenitore){var a=document.activeElement;if(a&&a!==document.body&&!contenitore.contains(a))ORIG[k]=a;else if(contenitore.hidden)ORIG[k]=null;}
function rendiOrigine(k,contenitore){
  var a=document.activeElement,o=ORIG[k];ORIG[k]=null;
  if(o&&o.isConnected&&(!a||a===document.body||contenitore.contains(a))){try{o.focus({preventScroll:true});}catch(e){}}
}
/** Tab dentro una finestra rimane dentro la finestra (focalizzabili e' in widget.ts). */
function trappolaTab(ev,contenitore){
  if(ev.key!=='Tab')return;
  var f=focalizzabili(contenitore),i=f.indexOf(document.activeElement);
  if(!f.length){ev.preventDefault();return;}
  if(ev.shiftKey){if(i<=0){ev.preventDefault();f[f.length-1].focus();}}
  else if(i<0||i===f.length-1){ev.preventDefault();f[0].focus();}
}
function modale(titolo,corpo,azioni){
  var m=$('#modale');ricordaOrigine('modale',m);m.textContent='';
  var az=E('div',{class:'az2'});
  (azioni||[]).forEach(function(a){az.appendChild(E('button',{class:'btn'+(a.pri?' pri':''),type:'button',on:{click:function(){if(a.fn)a.fn();else chiudiModale();}}},a.testo));});
  var dlg=E('div',{class:'sc2',role:'dialog','aria-modal':'true','aria-labelledby':'modale-t'},[E('h3',{id:'modale-t',text:titolo}),corpo,az]);
  dlg.addEventListener('keydown',function(ev){trappolaTab(ev,dlg);});
  m.appendChild(dlg);
  m.hidden=false;
  var primo=$('input,select,textarea',m)||$('button',az);if(primo)primo.focus();
}
function chiudiModale(){var m=$('#modale');var era=!m.hidden;m.hidden=true;m.textContent='';if(era)rendiOrigine('modale',m);}
function chiedi(titolo,testo,okTesto,fn){modale(titolo,E('p',{text:testo}),[{testo:'Annulla'},{testo:okTesto,pri:true,fn:function(){chiudiModale();fn();}}]);}
/** Pannello laterale (dettaglio): non modale, ma e' una finestra con nome; il fuoco va sul titolo all'apertura e torna dov'era alla chiusura. */
function drawer(titolo,corpo){
  var d=$('#dettaglio');ricordaOrigine('dettaglio',d);d.textContent='';
  var t=E('h2',{class:'dr-t',id:'dettaglio-t',tabindex:'-1',text:titolo});
  d.setAttribute('role','dialog');d.setAttribute('aria-labelledby','dettaglio-t');
  d.appendChild(E('div',{class:'hd'},[t,E('span',{class:'sp'}),btn('',chiudiDrawer,'ghost ic sm','chiudi')]));
  d.appendChild(E('div',{class:'bd'},corpo));
  d.hidden=false;t.focus({preventScroll:true});
}
function chiudiDrawer(){var d=$('#dettaglio');var era=!d.hidden;d.hidden=true;d.textContent='';if(era)rendiOrigine('dettaglio',d);}
function caricamento(vistaOggi){
  if(vistaOggi){caricamentoOggi();return;}
  var v=$('#vista');v.textContent='';v.setAttribute('aria-busy','true');
  v.appendChild(E('div',{class:'pg'},[E('div',{class:'sr',role:'status',text:'Caricamento in corso'}),E('div',{class:'skel t','aria-hidden':'true'}),E('div',{class:'kpis','aria-hidden':'true'},[E('div',{class:'skel k'}),E('div',{class:'skel k'}),E('div',{class:'skel k'}),E('div',{class:'skel k'})]),E('div',{class:'skel b','aria-hidden':'true'})]));
}
function errVista(e){if(e&&e.dati&&e.dati.rifai_login)riautentica(e.dati).then(function(ok){if(ok)carica();});var v=$('#vista');v.textContent='';v.removeAttribute('aria-busy');v.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare questa pagina. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',S.opz?carica:function(){location.reload();},'sm')]));}
/** Pagina standard: contenitore con titolo, sottotitolo e azioni; restituisce il contenitore dove aggiungere il resto. */
function pagina(titolo,azioni,sotto){
  var v=$('#vista');v.textContent='';v.removeAttribute('aria-busy');
  var pg=E('div',{class:'pg'},E('div',{class:'pg-h'},[E('div',null,[E('h1',{text:titolo}),sotto?E('div',{class:'sub',text:sotto}):null]),azioni?E('div',{class:'azioni'},azioni):null]));
  v.appendChild(pg);return pg;
}

// ---------------------------------------------------------------- rotte, barra laterale, barra in alto
/** Percorso dell'hash (#/sez/sub/id/par) e parametri dopo il punto interrogativo (qs, senza prototipo: i nomi come constructor non esistono), per esempio #/ticket?stato=aperto. */
function rotta(){
  var h=location.hash.replace(/^#\/?/,''),qi=h.indexOf('?'),qs=Object.create(null);
  if(qi>=0){
    h.slice(qi+1).split('&').forEach(function(c){
      if(!c)return;
      var k=c.indexOf('='),n=k<0?c:c.slice(0,k),v=k<0?'':c.slice(k+1);
      try{qs[decodeURIComponent(n)]=decodeURIComponent(v.replace(/\+/g,' '));}catch(e){}
    });
    h=h.slice(0,qi);
  }
  var p=h.split('/').map(function(x){try{return decodeURIComponent(x);}catch(e){return x;}});
  return {sez:p[0]||'oggi',sub:p[1]||'',id:p[2]||'',par:p[3]||'',qs:qs};
}
/** Aggiunge al percorso i parametri non vuoti: conQuery('ticket',{stato:'aperto'}) = 'ticket?stato=aperto'. */
function conQuery(path,par){
  var q=Object.keys(par||{}).filter(function(k){return par[k]!==''&&par[k]!=null;}).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(par[k]);}).join('&');
  return q?path+'?'+q:path;
}
function vai(path){var h='#/'+path;if(location.hash===h)carica();else location.hash=h;}
var VOCI=[
  {sec:'Lavoro'},
  {id:'oggi',nome:'Oggi',ic:'oggi'},
  {id:'ticket',nome:'Ticket',ic:'ticket',badge:'ticket'},
  {id:'crm',nome:'CRM',ic:'crm',sub:[['clienti','Clienti'],['trattative','Pipeline'],['dafare','Da fare','attivita'],['duplicati','Duplicati']]},
  {id:'fatture',nome:'Fatturazione',ic:'fatture',perm:'fatture'},
  {id:'proforme',nome:'Proforme da approvare',ic:'documento',perm:'proforme',badge:'proforme'},
  {sec:'Gestione'},
  {id:'report',nome:'Report',ic:'report'},
  {id:'avvisi',nome:'Avvisi',ic:'campana',perm:'avvisi',badge:'avvisi'},
  {id:'impostazioni',nome:'Impostazioni',ic:'impostazioni',vai:'impostazioni/'}
];
var NOMI_SEZ={oggi:'Oggi',ticket:'Ticket',crm:'CRM',fatture:'Fatturazione',proforme:'Proforme da approvare',report:'Report',avvisi:'Avvisi',impostazioni:'Impostazioni'};
var SOTTO_NOMI={clienti:'Clienti',trattative:'Pipeline',lead:'Lead',dafare:'Da fare',duplicati:'Duplicati',sla:'SLA',risposte:'Risposte rapide',variabili:'Variabili',fatturazione:'Fatturazione',business:'Business',utenti:'Utenti',registro:'Registro attività',personalizza:'Personalizza',ticket:'Ticket',clienti2:'Clienti',fatturato:'Fatturato'};
var ULTIMO_TITOLO='';
/** Titolo della pagina per la rotta corrente: dal particolare al generale, per esempio "Clienti · CRM · Gestione" (WCAG 2.4.2). */
function titoloRotta(){
  var R=rotta(),parti=[],sez=NOMI_SEZ[R.sez]||'Oggi';
  if(R.sez==='oggi'&&R.sub==='w'){var def=ESPANSI[R.id];if(def)parti.push(def.titolo);}
  else if(R.sez==='crm'&&R.id)parti.push('Scheda cliente');
  else if(R.sub&&SOTTO_NOMI[R.sub]&&R.sez!=='fatture'&&R.sez!=='ticket'&&R.sez!=='oggi')parti.push(SOTTO_NOMI[R.sub]);
  parti.push(sez);
  return parti.join(' · ')+' · Gestione';
}
/** Aggiorna il titolo della scheda; con annuncio=true lo legge anche ai lettori di schermo quando cambia (la pagina cambia senza ricaricarsi). */
function aggiornaTitolo(annuncio){
  var t=titoloRotta();document.title=t;
  if(annuncio&&ULTIMO_TITOLO&&t!==ULTIMO_TITOLO)annuncia(t.replace(/ · Gestione$/,''),false);
  ULTIMO_TITOLO=t;
}
// "Vai al contenuto": il collegamento punta a #vista, ma il router vive nell'hash: si sposta solo il fuoco
document.addEventListener('click',function(ev){
  var a=ev.target.closest&&ev.target.closest('a.salta');if(!a)return;
  ev.preventDefault();var v=$('#vista');v.focus();if(v.scrollIntoView)v.scrollIntoView({block:'start'});
});
function menuWs(ancora){
  var bus=S.opz.business||[];
  var voci=[{titolo:'Attività'},{testo:'Tutte le attività',icona:'livelli',on:!S.business,fn:function(){impostaBusiness('');}}].concat(bus.map(function(b){return {testo:nomeBiz(b),punto:b,on:S.business===b,fn:function(){impostaBusiness(b);}};}));
  popover(ancora,vociMenu(voci));
}
function impostaBusiness(b){if(b==='Da verificare')return;S.business=b;setPref('business',b);aggiornaBadge();carica();}
function menuUtente(ancora){
  var tema=pref('tema','auto');
  popover(ancora,vociMenu([
    {titolo:S.me.nome+' · '+S.me.ruoli.join(', ')},
    {testo:'Tema chiaro',icona:'sole',on:tema==='chiaro',fn:function(){setPref('tema','chiaro');applicaTema();}},
    {testo:'Tema scuro',icona:'luna',on:tema==='scuro',fn:function(){setPref('tema','scuro');applicaTema();}},
    {testo:'Tema automatico',icona:'schermo',on:tema!=='chiaro'&&tema!=='scuro',fn:function(){setPref('tema','auto');applicaTema();}},
    {sep:1},
    {testo:'Scorciatoie da tastiera',icona:'comando',hint:'?',fn:aiuto},
    {testo:'Impostazioni',icona:'impostazioni',fn:function(){vai('impostazioni/'+(puo('impostazioni')?'sla':'personalizza'));}},
    {sep:1},
    {testo:'Esci',icona:'esci',fn:function(){esci();}}
  ]),{sopra:true});
}
/**
 * «Esci»: al clic la pagina si copre subito e parte una sola richiesta, senza corpo; il servizio dice dove andare. Se non riesce lo dice, con
 * «Riprova», e non finge l'uscita.
 */
function esci(){
  if(esci.attesa)return esci.attesa;
  var v=esci.velo||(esci.velo=E('div',{class:'uscita',role:'alertdialog','aria-modal':'true','aria-labelledby':'uscita-t'}));
  if(!esci.aperto){
    chiudiPop();
    var a=esci.aperto={origine:document.activeElement,inerti:[]};
    Array.prototype.slice.call(document.body.children).forEach(function(n){
      if(n.getAttribute('inert')===null){n.setAttribute('inert','');a.inerti.push(n);}
    });
    document.body.appendChild(v);
  }
  function mostra(testo,ruolo,azioni){
    var t=E('p',{id:'uscita-t',tabindex:'-1',role:ruolo,text:testo});
    v.textContent='';v.appendChild(t);
    if(azioni)v.appendChild(E('div',{class:'az'},azioni));else t.focus();
  }
  function chiudi(){
    var a=esci.aperto;esci.aperto=null;
    document.body.removeChild(v);
    a.inerti.forEach(function(n){n.removeAttribute('inert');});
    if(a.origine&&a.origine.focus)a.origine.focus();
  }
  mostra('Uscita in corso…','status');
  var ferma=new AbortController(),scadenza=setTimeout(function(){ferma.abort();},10000); // senza risposta entro 10 s si può riprovare
  esci.attesa=fetch('/dashboard/logout',{method:'POST',signal:ferma.signal,credentials:'same-origin',headers:{Accept:'application/json','X-Richiesta':'portale'}}).then(function(r){
    if(!r.ok)throw new Error('uscita');
    return r.json();
  }).then(function(j){
    if(!j||!j.url)throw new Error('uscita');
    clearTimeout(scadenza);
    location.replace(j.url);
  }).catch(function(){
    clearTimeout(scadenza);
    esci.attesa=null;
    var su=E('button',{type:'button',class:'btn pri',text:'Riprova',on:{click:function(){esci();}}});
    mostra('Uscita non riuscita: sei ancora dentro.','alert',[E('button',{type:'button',class:'btn',text:'Chiudi',on:{click:chiudi}}),su]);
    su.focus();
  });
  return esci.attesa;
}
// Tasto Indietro: una pagina ripresa dalla memoria del browser si ricarica, e senza sessione va al login.
window.addEventListener('pageshow',function(ev){if(ev.persisted)location.reload();});
function menu(){
  var R=rotta(),l=$('#lato'),fa=document.activeElement,chiave=fa&&l.contains(fa)?fa.getAttribute('data-nav'):null;
  var pa=popAperto&&popAperto.ancora&&l.contains(popAperto.ancora)?popAperto:null,chPop=pa?pa.ancora.getAttribute('data-nav'):null;
  l.textContent='';
  var ws=E('button',{type:'button','data-pop':'1','data-nav':'ws',class:'ws-sw','aria-label':'Attività: '+(S.business?nomeBiz(S.business):'Tutte le attività'),on:{click:function(e){menuWs(e.currentTarget);}}},[E('span',{class:'lg'},S.business?iniziali(nomeBiz(S.business)):I('livelli')),E('span',{class:'tx'},[E('b',null,[S.business?puntoBiz(S.business):null,S.business?nomeBiz(S.business):'Tutte le attività']),E('span',{text:'Attività'})]),I('su-giu','s')]);
  l.appendChild(ws);
  VOCI.forEach(function(v){
    if(v.sec){l.appendChild(E('div',{class:'cap nav-sec',text:v.sec}));return;}
    if(v.perm&&!puo(v.perm))return;
    var vai0=v.sub?v.sub.filter(function(s){return !s[3]||puo(s[3]);})[0][0]:'';if(v.id==='impostazioni')vai0=puo('impostazioni')?'sla':'personalizza';
    var b=E('button',{class:'nav-i'+(R.sez===v.id?' on':''),type:'button','data-nav':'n:'+v.id,title:v.nome,'aria-label':v.nome+(v.badge&&S.badge[v.badge]?', '+S.badge[v.badge]+' da vedere':''),'aria-current':R.sez===v.id&&!(v.sub&&R.sub)?'page':null,on:{click:function(){vai(v.id+(vai0?'/'+vai0:''));}}},[I(v.ic),E('span',{class:'t',text:v.nome})]);
    if(v.badge&&S.badge[v.badge])b.appendChild(E('span',{class:'bd',text:S.badge[v.badge]}));
    l.appendChild(b);
    if(v.sub&&R.sez===v.id)v.sub.forEach(function(s){
      if(s[3]&&!puo(s[3]))return;
      var sb=E('button',{class:'nav-i sub'+(R.sub===s[0]?' on':''),type:'button','data-nav':'n:'+v.id+'/'+s[0],'aria-current':R.sub===s[0]?'page':null,'aria-label':s[1]+(s[2]&&S.badge[s[2]]?', '+S.badge[s[2]]+' scadute':''),on:{click:function(){vai(v.id+'/'+s[0]);}}},[E('span',{class:'t',text:s[1]})]);
      if(s[2]&&S.badge[s[2]])sb.appendChild(E('span',{class:'bd r',text:S.badge[s[2]]}));
      l.appendChild(sb);
    });
  });
  l.appendChild(E('button',{type:'button','data-pop':'1','data-nav':'utente',class:'user-card','aria-label':'Menu utente: '+S.me.nome+', '+S.me.ruoli.join(', '),on:{click:function(e){menuUtente(e.currentTarget);}}},[av(S.me.nome,'g'),E('span',{class:'tx'},[E('b',{text:S.me.nome}),E('span',{text:S.me.ruoli.join(', ')})]),I('su-giu','s')]));
  aggiornaBriciole();
  // il menu si ridisegna ad ogni cambio pagina e ogni minuto (badge): se il fuoco era qui dentro, resta sulla stessa voce
  if(chiave){var tt=l.querySelector('[data-nav="'+chiave+'"]');if(tt)tt.focus({preventScroll:true});}
  // un popover aperto sul selettore attivita' o sulla scheda utente resta agganciato al pulsante ridisegnato (stato e ritorno del fuoco)
  if(pa&&chPop){var nu=l.querySelector('[data-nav="'+chPop+'"]');if(nu){nu.setAttribute('aria-expanded','true');nu.setAttribute('aria-haspopup',pa.ancora.getAttribute('aria-haspopup')||'menu');pa.ancora=nu;}else chiudiPop();}
}
function aggiornaBriciole(){
  var c=$('#crumb');if(!c)return;
  var R=rotta();c.textContent='';
  c.hidden=R.sez==='oggi';
  if(R.sez==='oggi')return; // la pagina Oggi ha già il suo titolo: niente ripetizione nella barra
  var parti=[NOMI_SEZ[R.sez]||'Oggi'];
  if(R.sub&&SOTTO_NOMI[R.sub]&&R.sez!=='fatture')parti.push(SOTTO_NOMI[R.sub]);
  parti.forEach(function(p,i){if(i)c.appendChild(I('destra','s'));c.appendChild(i===parti.length-1?E('b',{text:p,'aria-current':'page'}):E('span',{text:p}));});
}
/** In Oggi (S.oggiVivo) il 401 lo gestisce la pagina (segnaScaduta, oggi.ts): invito per l'OTP, popup «sessione finita». Altrove il popup lo apre chiama. */
function aggiornaBadge(){
  var opz={senzaLogin:Boolean(S.oggiVivo),sfondo:true};
  function ko(e){if(e&&e.status===401&&S.oggiVivo)segnaScaduta(e);}
  var p=[api('/ticket-viste',{business:bz()},opz).then(function(c){S.badge.ticket=c.da_prendere||0;}).catch(ko),
    api('/crm/da-fare',{mie:'true',solo_conteggio:'true',business:bz()},opz).then(function(c){S.badge.attivita=c.n_scaduti||0;}).catch(ko)];
  if(puo('avvisi'))p.push(av_conteggio(opz)); // campanella e badge della voce Avvisi (solo owner)
  if(puo('proforme'))p.push(pf_conteggio(opz)); // badge della voce Proforme da approvare (solo owner)
  return Promise.all(p).then(menu);
}
function menuNuovo(ancora){
  var v=[];
  if(puo('ticketScrive'))v.push({testo:'Nuovo ticket',icona:'ticket',fn:function(){nuovoTicket();}});
  if(puo('crmAnagrafica'))v.push({testo:'Nuovo cliente',icona:'azienda',fn:function(){nuovoCliente();}});
  if(puo('crmAnagrafica'))v.push({testo:'Nuovo lead',icona:'trattativa',fn:function(){nuovoLead();}});
  if(!v.length)return;
  popover(ancora,vociMenu(v),{destra:true});
}
function disegnaBarra(){
  var b=$('#barra');b.textContent='';
  b.appendChild(E('button',{class:'btn ghost ic sm',type:'button',title:'Comprimi o espandi il menu','aria-label':'Comprimi o espandi il menu laterale','aria-pressed':pref('lato','largo')==='stretto'?'true':'false',on:{click:function(ev){var st=pref('lato','largo')==='stretto';setPref('lato',st?'largo':'stretto');applicaTema();ev.currentTarget.setAttribute('aria-pressed',st?'false':'true');}}},I('pannello')));
  b.appendChild(E('nav',{class:'crumb',id:'crumb','aria-label':'Percorso'}));
  b.appendChild(E('span',{class:'sp'}));
  var camp=av_campanella();if(camp)b.appendChild(camp);
  b.appendChild(E('button',{type:'button',class:'cmd',on:{click:function(){paletta();}},'aria-label':'Cerca o esegui un comando'},[I('cerca','s'),E('span',{class:'sp',text:'Cerca o esegui un comando'}),E('kbd',{text:'⌘K'})]));
  if(puo('ticketScrive')||puo('crmScrive'))b.appendChild(E('button',{type:'button','data-pop':'1',class:'btn pri','aria-label':'Nuovo',on:{click:function(e){menuNuovo(e.currentTarget);}}},[I('piu','s'),E('span',{class:'bt',text:'Nuovo'})]));
  aggiornaBriciole();
}

// ---------------------------------------------------------------- palette comandi (Cmd/Ctrl+K oppure /)
function paletta(){
  chiudiPop();
  var p=$('#palette');ricordaOrigine('palette',p);p.textContent='';p.hidden=false;
  // schema "combobox + listbox": il fuoco resta nel campo, la voce evidenziata e' indicata da aria-activedescendant
  var inpP=E('input',{type:'text',placeholder:'Cerca ticket, clienti, documenti o scrivi un comando…',autocomplete:'off','aria-label':'Cerca o scrivi un comando',role:'combobox','aria-expanded':'true','aria-controls':'palette-ris','aria-autocomplete':'list'});
  var rs=E('div',{class:'rs',id:'palette-ris',role:'listbox','aria-label':'Risultati'});
  var esito=E('div',{class:'sr',role:'status','aria-live':'polite'});
  var dlgP=E('div',{class:'pl',role:'dialog','aria-modal':'true','aria-label':'Palette comandi'},[E('div',{class:'in'},[I('cerca'),inpP,E('kbd',{text:'Esc'})]),rs,esito,E('div',{class:'pf'},[E('span',null,'↑↓ per scorrere'),E('span',null,'Invio per aprire'),E('span',null,'Esc per chiudere')])]);
  dlgP.addEventListener('keydown',function(ev){trappolaTab(ev,dlgP);});
  p.appendChild(dlgP);
  var voci=[],ix=0,tm=null,ultimi={ticket:[],clienti:[],documenti:[]};
  function chiudi(){var era=!p.hidden;p.hidden=true;p.textContent='';if(era)rendiOrigine('palette',p);}
  function esegui(f){chiudi();f();}
  function comandi(){
    var c=[];
    if(puo('ticketScrive'))c.push(['Azioni','Nuovo ticket','piu',function(){nuovoTicket();}]);
    if(puo('crmAnagrafica'))c.push(['Azioni','Nuovo cliente','piu',function(){nuovoCliente();}]);
    if(puo('crmAnagrafica'))c.push(['Azioni','Nuovo lead','piu',function(){nuovoLead();}]);
    [['Oggi','oggi','oggi'],['Ticket','ticket','ticket'],['Clienti','crm','crm/clienti'],['Pipeline','trattativa','crm/trattative'],['Da fare','attivita','crm/dafare'],['Duplicati','unisci','crm/duplicati']].forEach(function(x){c.push(['Vai a',x[0],x[1],function(){vai(x[2]);}]);});
    if(puo('fatture'))c.push(['Vai a','Fatturazione','fatture',function(){vai('fatture');}]);
    if(puo('proforme'))c.push(['Vai a','Proforme da approvare','documento',function(){vai('proforme');}]);
    c.push(['Vai a','Report','report',function(){vai('report');}]);
    if(puo('avvisi'))c.push(['Vai a','Avvisi','campana',function(){vai('avvisi');}]);
    c.push(['Vai a','Impostazioni','impostazioni',function(){vai('impostazioni/'+(puo('impostazioni')?'sla':'personalizza'));}]);
    c.push(['Aspetto','Tema chiaro','sole',function(){setPref('tema','chiaro');applicaTema();}]);
    c.push(['Aspetto','Tema scuro','luna',function(){setPref('tema','scuro');applicaTema();}]);
    c.push(['Aspetto','Tema automatico','schermo',function(){setPref('tema','auto');applicaTema();}]);
    return c;
  }
  function disegna(){
    var q=inpP.value.trim().toLowerCase();rs.textContent='';voci=[];
    var gruppi={};
    comandi().filter(function(c){return !q||c[1].toLowerCase().indexOf(q)>=0;}).forEach(function(c){(gruppi[c[0]]=gruppi[c[0]]||[]).push(c);});
    function intestazione(t){rs.appendChild(E('div',{class:'h cap',role:'presentation',text:t}));}
    function voce(icona,testo,sub,fn){var el=E('button',{type:'button',class:'pop-i',role:'option',id:'palette-v'+voci.length,tabindex:'-1','aria-selected':'false',on:{click:function(){esegui(fn);},mousemove:function(){ix=voci.indexOf(el);evid();}}},[I(icona,'s'),E('span',null,testo),sub?E('span',{class:'hint',text:sub}):null]);rs.appendChild(el);voci.push(el);}
    if(ultimi.ticket.length){intestazione('Ticket');ultimi.ticket.forEach(function(x){voce('ticket',x.oggetto,x.cliente_nome||nomeBiz(x.business),function(){S.t.vista='tutti';vai('ticket/'+enc(x.ref));});});}
    if(ultimi.clienti.length){intestazione('Clienti');ultimi.clienti.forEach(function(x){voce('azienda',x.nome,x.email||x.partita_iva||'',function(){vai('crm/clienti/'+enc(x.clickup_task_id));});});}
    if(ultimi.documenti.length){intestazione('Documenti');ultimi.documenti.forEach(function(x){voce('documento',(x.tipo==='fattura'?'Fattura ':x.tipo==='nota_credito'?'Nota di credito ':'Proforma ')+x.numero+'/'+x.anno,x.cliente_nome||'',function(){vai('fatture/'+enc(x.ref));});});}
    Object.keys(gruppi).forEach(function(g){intestazione(g);gruppi[g].forEach(function(c){voce(c[2],c[1],'',c[3]);});});
    if(!voci.length)rs.appendChild(vuoto('Nessun risultato','Prova con il nome di un cliente, un oggetto o un numero di documento.','cerca'));
    esito.textContent=voci.length?voci.length+(voci.length===1?' risultato':' risultati'):'Nessun risultato';
    ix=0;evid();
  }
  function evid(){
    voci.forEach(function(el,i){el.classList.toggle('hv',i===ix);el.setAttribute('aria-selected',i===ix?'true':'false');});
    if(voci[ix]){inpP.setAttribute('aria-activedescendant',voci[ix].id);if(voci[ix].scrollIntoView)voci[ix].scrollIntoView({block:'nearest'});}
    else inpP.removeAttribute('aria-activedescendant');
  }
  inpP.addEventListener('input',function(){
    var q=inpP.value.trim();clearTimeout(tm);
    if(q.length<2){ultimi={ticket:[],clienti:[],documenti:[]};disegna();return;}
    tm=setTimeout(function(){api('/cerca',{q:q,business:bz()}).then(function(r){ultimi=r;disegna();}).catch(function(){});},170);
    disegna();
  });
  inpP.addEventListener('keydown',function(ev){
    if(ev.key==='ArrowDown'){ev.preventDefault();ix=Math.min(ix+1,voci.length-1);evid();}
    else if(ev.key==='ArrowUp'){ev.preventDefault();ix=Math.max(ix-1,0);evid();}
    else if(ev.key==='Enter'){ev.preventDefault();if(voci[ix])voci[ix].click();}
    else if(ev.key==='Escape'){ev.stopPropagation();chiudi();}
  });
  p.addEventListener('mousedown',function(ev){if(ev.target===p)chiudi();});
  disegna();inpP.focus();
}
function aiuto(){
  var sezioni=[
    ['Generali',[['⌘K  o  /','Palette comandi: cerca ovunque ed esegui azioni'],['Esc','Chiudi finestre e pannelli'],['?','Questa guida']]],
    ['Ticket',[['j / k','Ticket successivo / precedente'],['a','Assegna a me il ticket aperto'],['r','Scrivi una risposta'],['e','Segna il ticket come risolto']]],
    ['Oggi',[['r','Aggiorna i dati ora (la pagina si aggiorna da sola ogni minuto)'],['f','Schermo intero nel pannello aperto'],['Esc','Nel pannello aperto chiude prima il menu, poi il pannello'],['1 – 4','Filtra la coda sul riquadro Da risolvere'],['0  o  Esc','Togli il filtro'],['j / k','Riga successiva / precedente della coda'],['a','Assegna a me il ticket della riga'],['x','Segna fatta l’attività della riga'],['Invio','Apri la riga'],['c','Apri il cliente della riga'],['z','Annulla l’ultima azione (entro 6 secondi)']]]
  ];
  var corpo=[];
  sezioni.forEach(function(sz){
    corpo.push(E('div',{class:'h cap',text:sz[0]}));
    sz[1].forEach(function(r){corpo.push(E('div',{class:'row'},[E('kbd',{text:r[0]}),E('span',{class:'ink2',text:r[1]})]));});
  });
  corpo.push(E('p',{class:'mut',text:'Le scorciatoie a un solo tasto si spengono in Impostazioni > Personalizza; ⌘K e Esc restano.'}));
  modale('Scorciatoie da tastiera',E('div',{class:'col'},corpo),[{testo:'Chiudi',pri:true}]);
}
document.addEventListener('keydown',function(ev){
  // con il popup dell'OTP aperto la pagina dietro non riceve tasti: Esc chiude solo il popup
  if(otp_aperto()){if(ev.key==='Escape'){ev.preventDefault();ev.stopPropagation();otp_esc();}return;}
  if(esci.aperto)return; // uscita in corso: la pagina coperta non riceve tasti
  var el=ev.target,tipo=el&&el.tagName;
  var scrive=tipo==='INPUT'||tipo==='TEXTAREA'||tipo==='SELECT'||(el&&el.isContentEditable);
  if((ev.metaKey||ev.ctrlKey)&&(ev.key==='k'||ev.key==='K')){ev.preventDefault();paletta();return;}
  if(ev.key==='Escape'){
    tipNascondi(); // un tooltip mostrato dal fuoco si toglie con Esc (WCAG 1.4.13); Esc continua poi per il resto
    // priorità: menu aperto > pannello di espansione > finestra o pannello laterale. Un solo livello per volta.
    // chi gestisce Esc dopo di noi (S.tasti) sa se c'era qualcosa da chiudere: in quel caso Esc ha già fatto il suo lavoro
    if(popAperto){chiudiPop();if(S.tasti&&!espansoAperto())S.tasti(ev,true);return;}
    if(espansoAperto()&&$('#modale').hidden){richiediChiusura();return;}
    var chiuso=!$('#modale').hidden||!$('#dettaglio').hidden||!$('#palette').hidden;
    chiudiModale();chiudiDrawer();if(S.tasti)S.tasti(ev,chiuso);return;
  }
  if(scrive||ev.metaKey||ev.ctrlKey||ev.altKey)return;
  // scorciatoie a un solo tasto: si possono spegnere in Impostazioni > Personalizza (WCAG 2.1.4); Esc e Cmd/Ctrl+K restano
  if(!scorciatoieAttive())return;
  if(ev.key==='/'){ev.preventDefault();paletta();return;}
  if(ev.key==='?'){if(!espansoAperto())aiuto();return;}
  if((ev.key==='z'||ev.key==='Z')&&annullaAvviso&&$('#modale').hidden&&$('#palette').hidden){ev.preventDefault();annullaAvviso();return;}
  // con il pannello di espansione aperto la pagina dietro non riceve i tasti (j k a x c 1-4 ...): il pannello ha i suoi
  if(espansoAperto())return;
  if(S.tasti)S.tasti(ev);
});
`;

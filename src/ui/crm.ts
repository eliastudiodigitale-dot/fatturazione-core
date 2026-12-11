// Sezione CRM: elenco clienti e scheda cliente a tre colonne (informazioni | referenti e note | documenti e progetti), letti e scritti su ClickUp (S3-B, S3-C);
// trattative a colonne trascinabili, attività raggruppate per scadenza, duplicati (ancora senza dati). Modello: i CRM professionali (HubSpot, Pipedrive).
export const CRM = String.raw`
function chipToggle(testo,attivo,onChange){
  var b=E('button',{type:'button',class:'fchip'+(attivo?' on':''),role:'switch','aria-checked':attivo?'true':'false',on:{click:function(){onChange(!attivo);}}},[attivo?I('fatto','s'):null,testo]);
  return b;
}
// ---------------------------------------------------------------- viste salvate (comune a clienti e fatture)
function barraViste(sezione,stato,ricarica){
  var chiavi=function(){var f={};Object.keys(stato).forEach(function(k){if(stato[k]!==''&&stato[k]!==false&&stato[k]!=null&&k!=='righe'&&k!=='offset'&&k!=='totale')f[k]=stato[k];});return f;};
  var apri=E('button',{type:'button','data-pop':'1',class:'btn sm'},[I('filtri','s'),'Viste'+(S.viste.length?' ('+S.viste.length+')':''),I('giu','s')]);
  apri.addEventListener('click',function(){
    var voci=S.viste.length?S.viste.map(function(v){return {testo:v.nome+(v.condivisa?' · condivisa':''),icona:'filtro',fn:function(){Object.keys(stato).forEach(function(k){delete stato[k];});Object.keys(v.filtro||{}).forEach(function(k){stato[k]=v.filtro[k];});ricarica();}};}):[{titolo:'Nessuna vista salvata'}];
    voci.push({sep:1});voci.push({testo:'Salva i filtri attuali…',icona:'piu',fn:function(){
      modale('Salva vista',E('div',{class:'col'},[campo('Nome',inp('vs-nome','','text',{maxlength:'60'})),E('label',{class:'ck'},[E('input',{type:'checkbox',id:'vs-cond'}),'Condividi con gli altri utenti'])]),[{testo:'Annulla'},{testo:'Salva',pri:true,fn:function(){
        var n=val('vs-nome');if(!n){avviso('Scrivi un nome',true);return;}
        chiama('POST','/viste',{sezione:sezione,nome:n,filtro:chiavi(),condivisa:spunta('vs-cond')}).then(function(){chiudiModale();avviso('Vista salvata');ricarica();}).catch(fallita);
      }}]);
    }});
    popover(apri,vociMenu(voci),{destra:true});
  });
  return apri;
}

// ---------------------------------------------------------------- clienti e referenti: lettura e scrittura su ClickUp (S3-B, S3-C)
/** ClickUp non risponde (502) o ha la coda piena (503): messaggio chiaro e Riprova, mai una pagina rotta. */
function crm_guasto(titolo,e){
  var pg=pagina(titolo);
  pg.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Dati non disponibili. '}),e&&e.status===503?'ClickUp ha troppe richieste in coda: riprova tra qualche secondo.':'ClickUp non risponde in questo momento: riprova tra poco.']),E('span',{class:'sp'}),btn('Riprova',carica,'sm')]));
  S.tasti=null;
}
/** Valore di un campo, o un trattino letto come "non indicato". */
function crm_v(x){return x?x:E('span',{class:'mut'},[E('span',{'aria-hidden':'true',text:'—'}),E('span',{class:'sr',text:'non indicato'})]);}
/** Attività del cliente: il pallino se la voce Business si traduce in un'attività, e sempre il nome scritto. */
function crm_attivita(x){
  if(!x.business_nome)return crm_v(null);
  return E('span',{class:'row'},[x.business?puntoBiz(x.business):null,E('span',{text:x.business_nome})]);
}
function crm_righeInfo(c,ha){
  var r=[];
  if(ha('azienda'))r.push(['Azienda',crm_v(c.azienda)]);
  if(ha('partita_iva'))r.push(['P.IVA',crm_v(c.partita_iva)]);
  if(ha('codice_fiscale'))r.push(['Codice fiscale',crm_v(c.codice_fiscale)]);
  if(ha('email'))r.push(['Email',crm_v(c.email)]);
  if(ha('telefono'))r.push(['Telefono',crm_v(c.telefono)]);
  if(ha('indirizzo'))r.push(['Indirizzo',crm_v(c.indirizzo)]);
  if(ha('pec'))r.push(['PEC',crm_v(c.pec)]);
  if(ha('sdi'))r.push(['Codice SDI',crm_v(c.sdi)]);
  if(ha('business'))r.push(['Attività',crm_attivita(c)]);
  if(c.creato_il)r.push(['Cliente dal',giorno(c.creato_il)]);
  return r;
}

// ---------------------------------------------------------------- moduli (nuovo cliente, modifica, referenti)
var CRM_CAMPI=[
  {k:'nome',t:'Nome',max:200,obbl:true},
  {k:'azienda',t:'Azienda',max:200},
  {k:'partita_iva',t:'Partita IVA',max:20,hint:'11 cifre, anche con IT davanti'},
  {k:'codice_fiscale',t:'Codice fiscale',max:20},
  {k:'email',t:'Email',max:254,tipo:'email'},
  {k:'telefono',t:'Telefono',max:40,tipo:'tel',hint:'con prefisso internazionale; se manca si aggiunge +39'},
  {k:'indirizzo',t:'Indirizzo',max:300},
  {k:'pec',t:'PEC',max:254,tipo:'email'},
  {k:'sdi',t:'Codice SDI',max:20,hint:'7 lettere o cifre'},
  {k:'note',t:'Note interne',max:4000,area:true}
];
var CRM_CAMPI_REF=[
  {k:'nome',t:'Nome',max:200,obbl:true},
  {k:'email',t:'Email',max:254,tipo:'email'},
  {k:'telefono',t:'Telefono',max:40,tipo:'tel',hint:'con prefisso internazionale; se manca si aggiunge +39'}
];
/**
 * Costruisce i campi di un modulo. def: campi di testo; voci: elenco dei campi che il servizio sa scrivere (se un campo non c'è, non si mostra);
 * menu: [{k,t,voci:[{id,nome}],obbl,attuale}] per i menu a tendina; orig: valori attuali (modifica) o null (creazione).
 * leggi() restituisce i campi da mandare: tutti quelli compilati in creazione, solo quelli cambiati in modifica (un campo svuotato parte vuoto).
 */
function crm_form(def,voci,menu,orig){
  var campi=E('div',{class:'campi'}),pref='crm-f-';
  def.forEach(function(d){
    if(d.k!=='nome'&&voci.indexOf(d.k)<0)return;
    var v=orig&&orig[d.k]!=null?orig[d.k]:'';
    var hid=pref+d.k+'-h';
    var ctrl=d.area?E('textarea',{id:pref+d.k,rows:'5',maxlength:String(d.max),'aria-describedby':'crm-err'+(d.hint?' '+hid:''),'aria-required':d.obbl?'true':null,text:v}):inp(pref+d.k,v,d.tipo||'text',{maxlength:String(d.max),autocomplete:'off','aria-describedby':'crm-err'+(d.hint?' '+hid:''),'aria-required':d.obbl?'true':null});
    campi.appendChild(E('div',{class:'f'+(d.area?' l':'')},[E('label',{for:pref+d.k,text:d.t+(d.obbl?' (obbligatorio)':'')}),ctrl,d.hint?E('span',{class:'mut',id:hid,text:d.hint}):null]));
  });
  (menu||[]).forEach(function(m){
    var opz=m.voci.map(function(x){return [x.id,x.nome];});
    // Menu obbligatorio (attività): niente voce vuota se c'è già un valore; facoltativo (ruolo): la voce vuota c'è sempre, anche in modifica (vuoto = svuota).
    var s=sel(pref+m.k,opz,m.attuale||(m.obbl&&m.voci.length===1?m.voci[0].id:''),m.obbl?(m.attuale?null:'Scegli…'):'Nessuno');
    if(m.obbl)s.setAttribute('aria-required','true');
    s.setAttribute('aria-describedby','crm-err');
    campi.appendChild(E('div',{class:'f'},[E('label',{for:pref+m.k,text:m.t+(m.obbl?' (obbligatorio)':'')}),s]));
  });
  var err=E('p',{id:'crm-err',role:'alert',class:'crm-err'});
  var corpo=E('div',null,[campi,err]);
  function leggi(){
    var o={};
    def.forEach(function(d){
      var e=$('#'+pref+d.k);if(!e)return;
      var v=e.value.trim();
      if(orig){if(v!==(orig[d.k]!=null?String(orig[d.k]).trim():''))o[d.k]=v;}
      else if(v!=='')o[d.k]=v;
    });
    (menu||[]).forEach(function(m){
      var e=$('#'+pref+m.k);if(!e)return;
      var v=e.value;
      if(orig){if(v!==(m.attuale||''))o[m.k]=v;}
      else if(v!=='')o[m.k]=v;
    });
    return o;
  }
  /** Mostra l'errore nel modulo (resta aperto) e segna il campo sbagliato. */
  function mostraErrore(e){
    $$('[aria-invalid]',corpo).forEach(function(x){x.removeAttribute('aria-invalid');});
    err.textContent='';
    var msg=e&&e.message?e.message:'Non è stato possibile salvare';
    if(e&&e.status===409&&e.dati&&e.dati.id){
      err.appendChild(T(msg+'. '));
      err.appendChild(E('a',{href:'#/crm/clienti/'+enc(e.dati.id),text:'Apri la scheda esistente'}));
    }else err.textContent=msg;
    var c=e&&e.dati&&e.dati.campo?$('#'+pref+e.dati.campo):null;
    if(c){c.setAttribute('aria-invalid','true');c.focus();}
  }
  return {corpo:corpo,leggi:leggi,mostraErrore:mostraErrore};
}
/** Apre il modulo: Salva e' disabilitato mentre la richiesta e' in corso; invia(valori) restituisce una promessa, se riesce il modulo si chiude. */
function crm_modulo(titolo,form,invia){
  modale(titolo,form.corpo,[{testo:'Annulla'},{testo:'Salva',pri:true,fn:function(){
    var b=$('#modale .btn.pri'),v=form.leggi();
    if(!Object.keys(v).length){chiudiModale();return;}
    if(b){b.disabled=true;b.textContent='Salvataggio…';}
    invia(v).then(function(){chiudiModale();crm_fuoco();},function(e){
      if(b){b.disabled=false;b.textContent='Salva';}
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      form.mostraErrore(e);
    });
  }}]);
}
/** La pagina e' stata ridisegnata: il pulsante da cui si e' partiti non esiste piu', il fuoco va sul titolo (o su Modifica) invece di perdersi. */
function crm_fuoco(){
  if(document.activeElement&&document.activeElement!==document.body)return;
  var f=$('#crm-modifica')||$('h1');
  if(f){if(f.tagName==='H1')f.setAttribute('tabindex','-1');f.focus({preventScroll:true});}
}
/** Vero se la pagina aperta e' ancora la scheda di questo cliente: dopo una richiesta lenta l'utente puo' essere andato altrove e la scheda non va ridisegnata sopra la pagina nuova. */
function crm_inScheda(id){
  var R=rotta();
  return Boolean(S.cl&&S.cl.id===id&&R.sez==='crm'&&R.sub==='clienti'&&R.id===id);
}
/** Modifica ottimistica: la pagina mostra subito il nuovo valore; se il servizio rifiuta, si torna al valore precedente (#65). Restituisce la promessa della richiesta. */
function crm_ottimistico(c,muta,chiamata,okMsg){
  var id=c.clickup_task_id,prima=JSON.parse(JSON.stringify(c));
  muta(c);crm_disegna(c);
  return chiamata().then(function(r){
    avviso(okMsg);
    return api('/clienti/'+enc(id)+'/scheda').then(function(n){if(crm_inScheda(id)){S.cl.dati=n;crm_disegna(n);}},function(){});
  },function(e){
    if(crm_inScheda(id)){S.cl.dati=prima;crm_disegna(prima);}
    throw e;
  });
}

// ---------------------------------------------------------------- elenco clienti
function parametriClienti(){return {business:bz(),q:S.c.q};}
function clienti(){
  var c=S.c;
  return Promise.all([api('/viste',{sezione:'clienti'}).catch(function(){return {viste:[]};}),api('/clienti',Object.assign(parametriClienti(),{limite:PAG,offset:c.offset||0}))]).then(function(r){
    S.viste=r[0].viste;var d=r[1];
    c.righe=(c.offset?(c.righe||[]):[]).concat(d.clienti);
    var cp=d.campi||[],ha=function(k){return cp.indexOf(k)>=0;};
    var pg=pagina('Clienti',[puo('crmAnagrafica')?btn('Nuovo cliente',nuovoCliente,'pri','piu'):null],num(d.totale)+' clienti in anagrafica');
    var q=E('input',{type:'search',id:'c-q',value:c.q||'',placeholder:'Cerca per nome del cliente','aria-label':'Cerca clienti per nome'});
    var rifai=function(){c.offset=0;carica();};
    q.addEventListener('keydown',function(e){if(e.key==='Enter'){var t=q.value.trim();if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}c.q=t;rifai();}});
    var tb=E('div',{class:'fbar'},[q,E('span',{class:'sp'}),barraViste('clienti',c,carica)]);
    var corpo=E('tbody');
    c.righe.forEach(function(x){
      corpo.appendChild(E('tr',{class:'cl',on:{click:function(){vai('crm/clienti/'+enc(x.clickup_task_id));}}},[
        E('td',null,E('span',{class:'cm'},[av(x.nome,'g'),E('span',null,[E('b',null,E('a',{class:'rl',href:'#/crm/clienti/'+enc(x.clickup_task_id),text:x.nome,on:{click:function(ev){ev.stopPropagation();}}})),x.azienda?E('span',{class:'s',text:x.azienda}):null])])),
        E('td',null,crm_attivita(x)),
        ha('partita_iva')?E('td',null,crm_v(x.partita_iva)):null,
        E('td',null,x.email||x.telefono?[x.email?E('div',{text:x.email}):null,x.telefono?E('div',{class:x.email?'mut':'',text:x.telefono}):null]:crm_v(null))
      ]));
    });
    var tab=E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Clienti in anagrafica'}),E('thead',null,E('tr',null,[E('th',{scope:'col',text:'Cliente'}),E('th',{scope:'col',text:'Attività'}),ha('partita_iva')?E('th',{scope:'col',text:'P.IVA'}):null,E('th',{scope:'col',text:'Contatto'})])),corpo]);
    var pn=E('div',{class:'card sp0'},[tb,d.vecchio?E('div',{class:'mut',role:'status',text:'ClickUp non risponde: si vedono dati di qualche minuto fa.'}):null,E('div',{class:'scroll'},tab)]);
    if(!c.righe.length)pn.appendChild(vuoto(c.q?'Nessun cliente con questa ricerca':'Nessun cliente da mostrare',c.q?'Prova con un altro nome.':'I clienti arrivano dalla lista Clienti di ClickUp.','crm'));
    if(c.righe.length<d.totale)pn.appendChild(E('div',{class:'more'},btn('Carica altri ('+num(d.totale-c.righe.length)+')',function(){c.offset=c.righe.length;carica();},'sm')));
    pg.appendChild(pn);
    S.tasti=null;
  }).catch(function(e){
    // Ricerca rifiutata dal server (troppo corta): si toglie e si ricarica l'elenco.
    if(e&&e.status===400&&c.q){var m=e.message;c.q='';c.offset=0;avviso(m,true);return clienti();}
    if(e&&(e.status===502||e.status===503)){crm_guasto('Clienti',e);return;}
    throw e;
  });
}
/** Nuovo cliente: nome, dati facoltativi e attività (obbligatoria, anche per l'owner). Il cliente nasce nello stato "in lavorazione" in ClickUp. */
function nuovoCliente(){
  if(!puo('crmAnagrafica'))return;
  api('/clienti-menu').then(function(m){
    if(!m.business.length){avviso('Nessuna attività disponibile per creare un cliente',true);return;}
    var pre=S.business&&m.business.some(function(x){return x.id===S.business;})?S.business:'';
    var form=crm_form(CRM_CAMPI,m.campi,[{k:'business',t:'Attività',voci:m.business,obbl:true,attuale:pre}],null);
    crm_modulo('Nuovo cliente',form,function(v){
      return chiama('POST','/clienti',v).then(function(r){avviso('Cliente creato');vai('crm/clienti/'+enc(r.clickup_task_id));});
    });
  },function(e){
    if(e&&(e.status===502||e.status===503)){avviso('ClickUp non risponde: riprova tra poco.',true);return;}
    fallita(e);
  });
}

// ---------------------------------------------------------------- scheda cliente
function schedaCliente(id){
  return api('/clienti/'+enc(id)+'/scheda').then(function(c){
    S.cl={id:id,dati:c};
    crm_disegna(c);
  },function(e){
    if(e&&e.status===404){
      var pg=pagina('Cliente non trovato',[btn('Torna ai clienti',function(){vai('crm/clienti');},'sm','indietro')]);
      pg.appendChild(E('div',{class:'card'},vuoto('Cliente non trovato','Non esiste, oppure non è tra i clienti della tua attività.','crm')));
      S.tasti=null;return;
    }
    if(e&&(e.status===502||e.status===503)){crm_guasto('Cliente',e);return;}
    throw e;
  });
}
function crm_modificaCliente(c){
  var ha=function(k){return c.campi.indexOf(k)>=0;};
  var proprietario=S.me.business===null;
  var menu=[];
  if(proprietario&&ha('business')&&c.menu.business.length)menu.push({k:'business',t:'Attività',voci:c.menu.business,obbl:true,attuale:c.business||''});
  var form=crm_form(CRM_CAMPI,c.campi,menu,c);
  crm_modulo('Modifica cliente',form,function(v){
    return crm_ottimistico(c,function(x){
      Object.keys(v).forEach(function(k){
        if(k==='business'){var vc=c.menu.business.filter(function(o){return o.id===v[k];})[0];x.business=v[k];x.business_nome=vc?vc.nome:x.business_nome;}
        else x[k]=v[k]===''?null:v[k];
      });
    },function(){return chiama('PATCH','/clienti/'+enc(c.clickup_task_id),v);},'Cliente aggiornato');
  });
}
function crm_modificaReferente(c,x){
  var ha=function(k){return c.campi.indexOf(k)>=0;};
  var voci=['email','telefono'].filter(ha);
  var orig=x?{nome:x.nome,email:x.email,telefono:x.telefono}:null;
  var menu=[];
  if(ha('ruolo')&&c.menu.ruolo.length){
    var cur=x&&x.ruolo?c.menu.ruolo.filter(function(o){return o.nome===x.ruolo;})[0]:null;
    menu.push({k:'ruolo',t:'Ruolo',voci:c.menu.ruolo,attuale:cur?cur.id:''});
  }
  var form=crm_form(CRM_CAMPI_REF,voci,menu,orig);
  crm_modulo(x?'Modifica referente':'Nuovo referente',form,function(v){
    var nomeRuolo=function(){var o=c.menu.ruolo.filter(function(r){return r.id===v.ruolo;})[0];return o?o.nome:null;};
    return crm_ottimistico(c,function(d){
      if(x){
        var r=d.referenti.filter(function(y){return y.id===x.id;})[0];
        if(r)Object.keys(v).forEach(function(k){r[k==='ruolo'?'ruolo':k]=k==='ruolo'?nomeRuolo():(v[k]===''?null:v[k]);});
      }else d.referenti.push({id:'nuovo',nome:v.nome,email:v.email||null,telefono:v.telefono||null,ruolo:v.ruolo?nomeRuolo():null});
    },function(){return x?chiama('PATCH','/contatti/'+enc(x.id),v):chiama('POST','/clienti/'+enc(c.clickup_task_id)+'/contatti',v);},x?'Referente aggiornato':'Referente aggiunto');
  });
}
/** Archiviare un referente lo toglie dalla scheda ma non lo cancella: in ClickUp resta tra le task archiviate. */
function crm_archiviaReferente(c,x){
  chiedi('Archivia referente','Il referente sparisce dalla scheda ma non viene cancellato: in ClickUp resta tra le task archiviate.','Archivia',function(){
    crm_ottimistico(c,function(d){d.referenti=d.referenti.filter(function(y){return y.id!==x.id;});},function(){return chiama('DELETE','/contatti/'+enc(x.id));},'Referente archiviato').then(crm_fuoco,fallita);
  });
}
function crm_disegna(c){
  var v=$('#vista');v.textContent='';v.removeAttribute('aria-busy');
  var ha=function(k){return c.campi.indexOf(k)>=0;};
  var pg=E('div',{class:'pg'});v.appendChild(pg);
  pg.appendChild(E('div',{class:'hero'},[
    E('button',{class:'btn ghost ic',type:'button','aria-label':'Torna ai clienti',on:{click:function(){vai('crm/clienti');}}},I('indietro')),
    av(c.nome,'xl'),
    E('div',null,[E('h1',{text:c.nome}),E('div',{class:'row w'},[c.azienda?E('span',{class:'mut',text:c.azienda}):null,c.business_nome&&ha('business')?E('span',{class:'tag blu'},[c.business?puntoBiz(c.business):null,c.business_nome]):null])])
  ]));
  if(c.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: si vedono dati di qualche minuto fa.'}));
  var colonne=E('div',{class:'rec'});pg.appendChild(colonne);

  // sinistra: dati del cliente
  colonne.appendChild(E('div',{class:'card'},[E('div',{class:'h'},['Informazioni',E('span',{class:'sp'}),puo('crmAnagrafica')?E('button',{type:'button',class:'btn sm',id:'crm-modifica',on:{click:function(){crm_modificaCliente(c);}}},[I('modifica','s'),'Modifica']):null]),E('div',{class:'b',id:'info-c'},kv(crm_righeInfo(c,ha)))]));

  // centro: referenti e note interne
  var centro=E('div',{class:'col'});colonne.appendChild(centro);
  var rc=E('div',{class:'b'});
  if(!c.referenti.length)rc.appendChild(vuoto('Nessun referente','I referenti sono le sottotask del cliente in ClickUp.','utente'));
  c.referenti.forEach(function(x){
    var dettaglio=[x.ruolo,x.email,x.telefono].filter(Boolean).join(' · ');
    rc.appendChild(E('div',{class:'li crm-ref'},[av(x.nome),E('div',{class:'tt'},[E('b',{text:x.nome}),E('span',{text:dettaglio})]),
      puo('crmScrive')&&x.id!=='nuovo'?E('span',{class:'row'},[btn('',function(){crm_modificaReferente(c,x);},'ghost ic sm','modifica','Modifica il referente '+x.nome),btn('',function(){crm_archiviaReferente(c,x);},'ghost ic sm','elimina','Archivia il referente '+x.nome)]):null]));
  });
  centro.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Referenti',E('span',{class:'mut',text:String(c.referenti.length)}),E('span',{class:'sp'}),puo('crmScrive')?E('button',{type:'button',class:'btn sm',on:{click:function(){crm_modificaReferente(c,null);}}},[I('piu','s'),'Aggiungi referente']):null]),rc]));
  if(ha('note'))centro.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h',text:'Note interne'}),E('div',{class:'b'},c.note?E('div',{class:'nota-c',text:c.note}):vuoto('Nessuna nota',puo('crmAnagrafica')?'Le note si scrivono da Modifica.':'Nessuna nota sul cliente.','nota'))]));

  // destra: documenti e progetti collegati
  var dx=E('div',{class:'col'});colonne.appendChild(dx);
  if(c.documenti_stato!=='riservato'){
    var dc=E('div',{class:'b'});
    if(c.documenti_stato==='non_disponibile')dc.appendChild(E('div',{class:'mut',role:'status',text:'Documenti non disponibili: ClickUp non risponde o il collegamento ai clienti non è leggibile.'}));
    else if(!c.documenti.length)dc.appendChild(vuoto('Nessun documento','','documento'));
    else{
      c.documenti.forEach(function(d){dc.appendChild(E('div',{class:'li',tasto:'link',on:{click:function(){vai('fatture/'+enc(d.ref));}}},[E('div',{class:'tt'},[E('b',{text:(d.tipo==='fattura'?'Fattura ':'Proforma ')+d.numero+'/'+d.anno}),E('span',{text:giorno(d.data_riserva)+' · '+d.stato})]),E('span',{class:'nb num',text:euro2(Number(d.totale))})]));});
      if(c.documenti_totale>c.documenti.length)dc.appendChild(E('div',{class:'mut',text:'Altri '+num(c.documenti_totale-c.documenti.length)+' documenti: li trovi in Fatturazione.'}));
    }
    dx.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Documenti',c.documenti_stato==='ok'?E('span',{class:'mut',text:String(c.documenti_totale)}):null]),dc]));
  }
  if(ha('progetti')&&c.progetti.length)dx.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Progetti collegati',E('span',{class:'mut',text:String(c.progetti.length)})]),E('div',{class:'b'},c.progetti.map(function(p){return E('div',{class:'li'},E('div',{class:'tt'},E('b',{text:p.nome||'Progetto senza nome'})));}))]));
  S.tasti=null;
}
/** Nuova attività generica (dalla barra in alto o da Da fare). */
function nuovaAttivita(){
  var bus=S.me.business||S.opz.business||[];
  modale('Nuova attività',E('div',{class:'campi'},[campo('Cosa fare',inp('n-tit','','text',{maxlength:'300'}),'l'),campo('Tipo',sel('n-tipo',Object.keys(TIPI).map(function(k){return [k,TIPI[k]];}),'promemoria')),campo('Entro',inp('n-scad','','datetime-local')),campo('Assegnata a',sel('n-ass',utentiOpz(),io())),campo('Attività',sel('n-bus',bus.map(function(x){return [x,x];}),S.business||bus[0]||''))]),[{testo:'Annulla'},{testo:'Crea',pri:true,fn:function(){
    var b={titolo:val('n-tit'),tipo:val('n-tipo'),business:val('n-bus')};if(!b.titolo||!b.business){avviso('Servono testo e attività',true);return;}
    if(val('n-scad'))b.scadenza=new Date(val('n-scad')).toISOString();if(val('n-ass'))b.assegnato_a=val('n-ass');
    chiama('POST','/attivita',b).then(function(){chiudiModale();avviso('Attività creata');aggiornaBadge();carica();}).catch(fallita);
  }}]);
}

// ---------------------------------------------------------------- trattative
var FASI_APERTE=['nuova','contattato','proposta','trattativa'];
function modaleTrattativa(c){
  var bus=c&&c.businesses.length?c.businesses:(S.me.business||S.opz.business||[]);
  var corpo=E('div',{class:'campi'},[
    campo('Titolo',inp('no-tit','','text',{maxlength:'300'}),'l'),campo('Attività',sel('no-bus',bus.map(function(x){return [x,x];}),S.business||bus[0])),
    c?null:campo('Prospect (se non è ancora cliente)',inp('no-pro','')),campo('Valore stimato (€)',inp('no-val','','number',{min:'0',step:'1'})),
    campo('Chiusura prevista',inp('no-data','','date')),campo('Fase',sel('no-fase',FASI_APERTE.map(function(k){return [k,FASI[k]];}),'nuova')),campo('Responsabile',sel('no-ass',utentiOpz(),io()))
  ]);
  modale('Nuova trattativa'+(c?' per '+c.nome:''),corpo,[{testo:'Annulla'},{testo:'Crea',pri:true,fn:function(){
    var b={titolo:val('no-tit'),business:val('no-bus'),fase:val('no-fase')};if(!b.titolo||!b.business){avviso('Servono titolo e attività',true);return;}
    if(c)b.cliente=c.clickup_task_id;else if(val('no-pro'))b.prospect=val('no-pro');else{avviso('Indica un prospect',true);return;}
    if(val('no-val'))b.valore=Number(val('no-val'));if(val('no-data'))b.chiusura_prevista=val('no-data');if(val('no-ass'))b.assegnato_a=val('no-ass');
    chiama('POST','/opportunita',b).then(function(){chiudiModale();avviso('Trattativa creata');carica();}).catch(fallita);
  }}]);
}
function spostaTrattativa(id,fase){
  function vai2(extra){chiama('PATCH','/opportunita/'+id,Object.assign({fase:fase},extra||{})).then(function(){avviso('Trattativa spostata in "'+FASI[fase]+'"');carica();}).catch(function(e){fallita(e);carica();});}
  if(fase==='persa')modale('Motivo della perdita',E('div',null,campo('Perché è stata persa? (facoltativo)',inp('no-mot','','text',{maxlength:'300'}))),[{testo:'Annulla',fn:function(){chiudiModale();carica();}},{testo:'Segna come persa',pri:true,fn:function(){var m=val('no-mot');chiudiModale();vai2(m?{motivo_perdita:m}:null);}}]);
  else vai2();
}
function trattative(){
  var o=S.o,mie=o.mie===true;
  return api('/opportunita',{business:bz(),assegnato:mie?io():undefined,q:o.q,aperte:o.chiuse?'':'true'}).then(function(d){
    var tot=d.per_fase.filter(function(f){return FASI_APERTE.indexOf(f.fase)>=0;});
    var totale=tot.reduce(function(s,f){return s+(f.valore||0);},0),nAperte=tot.reduce(function(s,f){return s+f.n;},0);
    var pg=pagina('Trattative',[puo('crmAnagrafica')?btn('Nuova trattativa',function(){modaleTrattativa(null);},'pri','piu'):null],nAperte+' aperte'+(S.me.soldi?' · '+euro(totale)+' in corso':''));
    var q=E('input',{type:'search',id:'o-q',value:o.q||'',placeholder:'Cerca trattative','aria-label':'Cerca trattative'});
    q.addEventListener('keydown',function(e){if(e.key==='Enter'){o.q=q.value.trim();carica();}});
    pg.appendChild(E('div',{class:'row w',},[q,chipToggle('Solo le mie',mie,function(v){o.mie=v;carica();}),chipToggle('Mostra vinte e perse',o.chiuse,function(v){o.chiuse=v;carica();})]));
    var fasi=o.chiuse?Object.keys(FASI):FASI_APERTE;
    var kb=E('div',{class:'kb'});pg.appendChild(E('div',{class:'b',},kb));
    fasi.forEach(function(f){
      var righe=d.opportunita.filter(function(x){return x.fase===f;}),riep=d.per_fase.filter(function(x){return x.fase===f;})[0];
      var col=E('div',{class:'kc','data-fase':f},[E('h3',null,[E('span',{class:'t'},[FASI[f],E('span',{class:'nn',text:righe.length})]),E('span',{class:'num',text:riep&&riep.valore!=null?euro(riep.valore):''})])]);
      col.addEventListener('dragover',function(e){if(puo('crmAnagrafica')){e.preventDefault();col.classList.add('over');}});
      col.addEventListener('dragleave',function(){col.classList.remove('over');});
      col.addEventListener('drop',function(e){e.preventDefault();col.classList.remove('over');var id=e.dataTransfer&&e.dataTransfer.getData('text/plain');if(id&&puo('crmAnagrafica')){var orig=d.opportunita.filter(function(x){return String(x.id)===id;})[0];if(orig&&orig.fase!==f)spostaTrattativa(id,f);}});
      righe.forEach(function(x){
        var giorni=Math.floor((Date.now()-new Date(x.aggiornato_il).getTime())/864e5);
        var ferma=giorni>=14&&FASI_APERTE.indexOf(x.fase)>=0;
        var card=E('div',{class:'kd',draggable:puo('crmAnagrafica')?'true':null,'data-id':x.id},[
          E('div',{class:'row'},[E('b',{text:x.titolo}),E('span',{class:'sp'}),av(x.assegnato_a,null,true),
            // alternativa al trascinamento (WCAG 2.5.7): menu "Sposta in..." con le fasi
            puo('crmAnagrafica')?E('button',{type:'button','data-pop':'1',class:'btn ghost ic sm',title:'Sposta la trattativa','aria-label':'Sposta la trattativa: '+x.titolo,'aria-haspopup':'menu',on:{click:function(ev){
              popover(ev.currentTarget,vociMenu([{titolo:'Sposta in'}].concat(Object.keys(FASI).map(function(k){return {testo:FASI[k],on:x.fase===k,fn:function(){if(x.fase!==k)spostaTrattativa(x.id,k);}};}))),{destra:true});
            }}},I('altro','s')):null]),
          E('div',{class:'mut'},[x.cliente_task_id?E('a',{href:'#/crm/clienti/'+enc(x.cliente_task_id),text:x.cliente_nome||'cliente'}):(x.cliente_nome||'Prospect'),' · '+x.business]),
          E('div',{class:'row w'},[x.valore!=null?E('span',{class:'v',text:euro(x.valore)}):null,E('span',{class:'sp'}),ferma?tag('ferma da '+giorni+' g','ambra'):null,x.chiusura_prevista?E('span',{class:'mut',text:giorno(x.chiusura_prevista)}):null])
        ]);
        card.addEventListener('dragstart',function(e){e.dataTransfer.setData('text/plain',String(x.id));e.dataTransfer.effectAllowed='move';card.classList.add('dragging');});
        card.addEventListener('dragend',function(){card.classList.remove('dragging');});
        col.appendChild(card);
      });
      if(!righe.length)col.appendChild(E('div',{class:'mut tc',text:'Nessuna trattativa'}));
      kb.appendChild(col);
    });
    S.tasti=null;
  });
}

// ---------------------------------------------------------------- da fare
function dafare(){
  var a=S.a,mie=a.solo_mie!==false;
  return api('/attivita',{business:bz(),stato:a.stato==='completate'?'completate':'aperte',assegnato:mie?io():undefined,limite:200}).then(function(d){
    var pg=pagina('Da fare',[puo('crmScrive')?btn('Nuova attività',nuovaAttivita,'pri','piu'):null],'le attività e i promemoria '+(mie?'assegnati a te':'di tutti'));
    var nuova=inp('d-tit','','text',{maxlength:'300',placeholder:'Aggiungi un’attività e premi Invio','aria-label':'Nuova attività'});
    var quando=inp('d-quando','','datetime-local',{'aria-label':'Scadenza della nuova attività'});
    var aggiungi=function(){
      var t=nuova.value.trim();if(!t)return;
      var bus=S.business||(S.me.business&&S.me.business[0])||(S.opz.business||[])[0];
      if(!bus){avviso('Nessuna attività disponibile',true);return;}
      var b={titolo:t,tipo:'promemoria',business:bus,assegnato_a:io()};if(quando.value)b.scadenza=new Date(quando.value).toISOString();
      chiama('POST','/attivita',b).then(function(){avviso('Attività aggiunta');aggiornaBadge();carica();}).catch(fallita);
    };
    nuova.addEventListener('keydown',function(e){if(e.key==='Enter')aggiungi();});
    pg.appendChild(E('div',{class:'row w'},[puo('crmScrive')?[E('div',{class:'sp'},nuova),quando,btn('Aggiungi',aggiungi,'pri')]:E('span',{class:'sp'}),chipToggle('Solo le mie',mie,function(v){a.solo_mie=v;carica();}),chipToggle('Mostra le completate',a.stato==='completate',function(v){a.stato=v?'completate':'aperte';carica();})]));
    pg.appendChild(E('div',{class:'hid'}));
    var inizio=new Date();inizio.setHours(0,0,0,0);var fineOggi=new Date(inizio.getTime()+864e5),fra7=new Date(inizio.getTime()+8*864e5);
    var gruppi=[['Scadute',function(x){return x.scaduta&&new Date(x.scadenza)<inizio;},'rosso'],['Oggi',function(x){return x.scadenza&&new Date(x.scadenza)>=inizio&&new Date(x.scadenza)<fineOggi;}],['Prossimi 7 giorni',function(x){return x.scadenza&&new Date(x.scadenza)>=fineOggi&&new Date(x.scadenza)<fra7;}],['Più avanti',function(x){return x.scadenza&&new Date(x.scadenza)>=fra7;}],['Senza scadenza',function(x){return !x.scadenza;}]];
    if(a.stato==='completate')gruppi=[['Completate',function(){return true;}]];
    var usati={},mostrate=0,lista=E('div',{class:'col'});
    gruppi.forEach(function(g){
      var righe=d.attivita.filter(function(x){return !usati[x.id]&&g[1](x);});righe.forEach(function(x){usati[x.id]=1;});
      if(!righe.length)return;mostrate+=righe.length;
      lista.appendChild(E('div',{class:'gr '+(g[2]||'')},[E('h3',null,[E('span',{class:'cap',text:g[0]}),E('span',{class:'nn',text:righe.length})]),E('div',{class:'card sp0'},E('div',{class:'b'},righe.map(function(x){
        return E('div',{class:'li'},[
          puo('crmScrive')?E('input',{type:'checkbox',checked:Boolean(x.completata_il),'aria-label':'Fatta',on:{change:function(e){chiama('PATCH','/attivita/'+x.id,{completata:e.target.checked}).then(function(){aggiornaBadge();carica();}).catch(fallita);}}}):null,
          E('div',{class:'tt'},[E('b',{text:x.titolo}),E('span',{text:[TIPI[x.tipo]||x.tipo,x.assegnato_a].filter(Boolean).join(' · ')})]),
          x.cliente_task_id?E('a',{href:'#/crm/clienti/'+enc(x.cliente_task_id),text:x.cliente_nome||'cliente'}):null,
          x.scadenza?tag(data(x.scadenza),x.scaduta?'rosso':''):null
        ]);
      })))]));
    });
    if(!mostrate)lista.appendChild(E('div',{class:'card'},vuoto(a.stato==='completate'?'Nessuna attività completata':'Niente da fare','Le attività si creano qui sopra o dalla scheda di un cliente.','attivita')));
    pg.appendChild(lista);
    S.tasti=null;
  });
}
function duplicati(){
  return api('/clienti-duplicati').then(function(d){
    var pg=pagina('Possibili duplicati',null,'schede con la stessa partita IVA o la stessa email: si uniscono a mano in ClickUp');
    if(!d.duplicati.length){pg.appendChild(E('div',{class:'card'},vuoto('Nessun duplicato','Le schede con la stessa P.IVA o email compaiono qui.','unisci')));return;}
    var l=E('div',{class:'col'});pg.appendChild(l);
    d.duplicati.forEach(function(x){l.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h',text:(x.motivo==='email'?'Stessa email: ':'Stessa partita IVA: ')+x.valore}),E('div',{class:'b'},x.schede.map(function(s){return E('div',{class:'li',tasto:'link',on:{click:function(){vai('crm/clienti/'+enc(s.id));}}},[av(s.nome),E('div',{class:'tt'},E('b',{text:s.nome})),s.businesses.map(function(b){return tag(b,'blu');})]);}))]));});
    S.tasti=null;
  });
}
`;

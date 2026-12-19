// Sezione CRM: elenco clienti e scheda cliente a tre colonne (informazioni | referenti e note | documenti e progetti), letti e scritti su ClickUp (S3-B, S3-C);
// pipeline dei lead a colonne trascinabili (stati letti da ClickUp), scheda lead, promemoria "Da fare", conversione in cliente, email singola, duplicati. Modello: i CRM professionali (HubSpot, Pipedrive).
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
  colonne.appendChild(E('div',{class:'card'},[E('div',{class:'h'},['Informazioni',E('span',{class:'sp'}),puo('crmAnagrafica')&&c.email?E('button',{type:'button',class:'btn sm',on:{click:function(){modaleEmail('cliente',c.clickup_task_id,c.nome,c.email);}}},[I('email','s'),'Invia email']):null,puo('crmAnagrafica')?E('button',{type:'button',class:'btn sm',id:'crm-modifica',on:{click:function(){crm_modificaCliente(c);}}},[I('modifica','s'),'Modifica']):null]),E('div',{class:'b',id:'info-c'},kv(crm_righeInfo(c,ha)))]));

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
      c.documenti.forEach(function(d){dc.appendChild(E('div',{class:'li',tasto:'link',on:{click:function(){vai('fatture/'+enc(d.ref));}}},[E('div',{class:'tt'},[E('b',{text:(d.tipo==='fattura'?'Fattura ':d.tipo==='nota_credito'?'Nota di credito ':'Proforma ')+d.numero+'/'+d.anno}),E('span',{text:giorno(d.data_riserva)+' · '+d.stato})]),E('span',{class:'nb num',text:euro2(Number(d.totale))})]));});
      if(c.documenti_totale>c.documenti.length)dc.appendChild(E('div',{class:'mut',text:'Altri '+num(c.documenti_totale-c.documenti.length)+' documenti: li trovi in Fatturazione.'}));
    }
    dx.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Documenti',c.documenti_stato==='ok'?E('span',{class:'mut',text:String(c.documenti_totale)}):null]),dc]));
  }
  if(ha('progetti')&&c.progetti.length)dx.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Progetti collegati',E('span',{class:'mut',text:String(c.progetti.length)})]),E('div',{class:'b'},c.progetti.map(function(p){return E('div',{class:'li'},E('div',{class:'tt'},E('b',{text:p.nome||'Progetto senza nome'})));}))]));
  S.tasti=null;
}
// ---------------------------------------------------------------- pipeline dei lead (Lead-Outreach e pre-CLIENTI-B2B, #134, #143, #144)
// Colonne = stati letti da ClickUp (/crm/pipeline); nessuna fase scritta nel portale. Il lead vive in ClickUp: qui si legge e si scrive.
var CRM_PIPE_NOMI={outreach:'Lead-Outreach',b2b:'Pre-clienti B2B'};
/** Giorno di Roma di oggi (AAAA-MM-GG) spostato di n giorni. */
function crm_giornoPiu(n){
  var oggi=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()).split('-').map(Number);
  return new Date(Date.UTC(oggi[0],oggi[1]-1,oggi[2]+n)).toISOString().slice(0,10);
}
function crm_giornoIt(g){return g?g.slice(8,10)+'/'+g.slice(5,7)+'/'+g.slice(0,4):'-';}
/** Colore del segno dello stato: aperto neutro, vinto verde, perso ambra, chiuso grigio. */
function crm_tonoStato(c){return c==='vinto'?'verde':c==='perso'?'ambra':c==='aperto'?'blu':'';}
/** ClickUp non risponde o il CRM non e' acceso: messaggio chiaro, mai una pagina rotta. */
function crm_errorePipeline(titolo,e){
  if(e&&(e.status===502||e.status===503)){crm_guasto(titolo,e);return true;}
  return false;
}
/** Messaggio di un errore del server con l'eventuale link alla scheda esistente (solo all'owner il server manda l'id). */
function crm_messaggioErrore(e){
  var msg=e&&e.message?e.message:'Non è stato possibile completare l’operazione';
  if(e&&e.dati&&e.dati.id&&e.dati.codice==='cliente_gia_presente')return {testo:msg+'. ',link:'#/crm/clienti/'+enc(e.dati.id),linkTesto:'Apri la scheda esistente'};
  return {testo:msg};
}
function crm_mostra(el,e){
  var m=crm_messaggioErrore(e);el.textContent='';el.appendChild(T(m.testo));
  if(m.link)el.appendChild(E('a',{href:m.link,text:m.linkTesto}));
}
function spostaLead(id,stato,info){
  var p=info&&info.stati?info.stati.filter(function(s){return s.nome===stato;})[0]:null;
  chiama('PATCH','/crm/lead/'+enc(id),{stato:stato}).then(function(){
    avviso('Lead spostato in "'+stato+'"'+(p&&p.categoria==='vinto'?'. Per creare anche la scheda cliente usa "Converti in cliente".':''));carica();
  }).catch(function(e){fallita(e);carica();});
}
function pipeline(){
  var o=S.o;if(!o.pipe)o.pipe='outreach';if(!o.vista)o.vista='kanban';
  var filtri={pipeline:o.pipe,business:bz(),q:o.q||undefined,mie:o.mie?'true':undefined,chiusi:o.chiusi?'true':undefined,limite:500};
  return Promise.all([api('/crm/pipeline'),api('/viste',{sezione:'trattative'}).catch(function(){return {viste:[]};}),api('/crm/lead',filtri),api('/crm/statistiche',{pipeline:o.pipe,business:bz()})]).then(function(r){
    var info=r[0],d=r[2],st=r[3];S.viste=r[1].viste;
    var pg=pagina('Pipeline',[puo('crmAnagrafica')?btn('Nuovo lead',function(){modaleLead(info);},'pri','piu'):null],'lead e pre-clienti, letti da ClickUp');
    if(!info.attivo||!info.pipeline.length){pg.appendChild(E('div',{class:'card'},vuoto('CRM non disponibile','Servono ClickUp e le liste Lead-Outreach e pre-CLIENTI-B2B.','crm')));S.tasti=null;return;}
    var pi=info.pipeline.filter(function(x){return x.chiave===o.pipe;})[0]||info.pipeline[0];
    var sp=st.pipeline.filter(function(x){return x.chiave===pi.chiave;})[0];
    // scelta della pipeline (due liste separate) e vista
    var scelta=E('div',{class:'row w',role:'group','aria-label':'Pipeline'},info.pipeline.map(function(x){
      var on=x.chiave===pi.chiave;
      return E('button',{type:'button',class:'fchip'+(on?' on':''),'aria-pressed':on?'true':'false',on:{click:function(){o.pipe=x.chiave;o.stato='';carica();}}},[on?I('fatto','s'):null,x.nome]);
    }));
    var q=E('input',{type:'search',id:'o-q',value:o.q||'',placeholder:'Cerca per nome','aria-label':'Cerca lead per nome'});
    q.addEventListener('keydown',function(e){if(e.key==='Enter'){var t=q.value.trim();if(t!==''&&t.length<2){avviso('Scrivi almeno 2 caratteri',true);return;}o.q=t;carica();}});
    pg.appendChild(E('div',{class:'row w'},[scelta,q,chipToggle('Solo i miei',Boolean(o.mie),function(v){o.mie=v;carica();}),chipToggle('Mostra conclusi',Boolean(o.chiusi),function(v){o.chiusi=v;carica();}),E('span',{class:'sp'}),
      btn('Kanban',function(){o.vista='kanban';carica();},o.vista==='kanban'?'sm pri':'sm','kanban'),btn('Elenco',function(){o.vista='elenco';carica();},o.vista==='elenco'?'sm pri':'sm','filtri'),barraViste('trattative',o,carica)]));
    // numeri della pipeline: aperti, vinti, persi, tasso di conversione
    if(sp){
      var kp=function(t,v,s){return E('div',{class:'li'},[E('div',{class:'tt'},[E('b',{text:v}),E('span',{text:t})]),s?E('span',{class:'mut',text:s}):null]);};
      var soldi=pi.funzioni.valore;
      pg.appendChild(E('div',{class:'card sp0'},E('div',{class:'row w'},[
        kp('aperti',num(sp.aperti.n),soldi&&sp.aperti.valore!=null?euro(sp.aperti.valore):''),
        kp('acquisiti',num(sp.vinti.n),soldi&&sp.vinti.valore!=null?euro(sp.vinti.valore):''),
        kp('persi',num(sp.persi.n),''),
        kp('tasso di conversione',sp.tasso_conversione==null?'-':String(sp.tasso_conversione).replace('.',',')+'%','acquisiti su acquisiti più persi')
      ])));
    }
    if(d.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: si vedono dati di qualche minuto fa.'}));
    if(d.totale>d.lead.length)pg.appendChild(E('p',{class:'mut',role:'status',text:'Si vedono i primi '+num(d.lead.length)+' lead su '+num(d.totale)+': usa la ricerca o i filtri per restringere.'}));
    var righe=d.lead.filter(function(x){return x.pipeline===pi.chiave;});
    var conteggio={};d.per_stato.forEach(function(x){if(x.pipeline===pi.chiave)conteggio[x.stato]=x;});
    if(o.vista==='elenco')crm_elencoLead(pg,pi,righe);
    else crm_kanban(pg,pi,righe,conteggio,info);
    S.tasti=null;
  }).catch(function(e){
    if(e&&e.status===400&&S.o.q){var m=e.message;S.o.q='';avviso(m,true);return pipeline();}
    if(crm_errorePipeline('Pipeline',e))return;
    throw e;
  });
}
function crm_cartaLead(x,pi,info){
  var card=E('div',{class:'kd',draggable:puo('crmAnagrafica')?'true':null,'data-id':x.id},[
    E('div',{class:'row'},[E('b',null,E('a',{href:'#/crm/lead/'+enc(x.id),text:x.nome})),E('span',{class:'sp'}),x.assegnato_a?av(x.assegnato_a,null,true):null,
      // alternativa al trascinamento (WCAG 2.5.7): menu "Sposta in..." con gli stati letti da ClickUp
      puo('crmAnagrafica')?E('button',{type:'button','data-pop':'1',class:'btn ghost ic sm',title:'Sposta il lead','aria-label':'Sposta il lead: '+x.nome,'aria-haspopup':'menu',on:{click:function(ev){
        popover(ev.currentTarget,vociMenu([{titolo:'Sposta in'}].concat(pi.stati.map(function(s){return {testo:s.nome,on:x.stato===s.nome,fn:function(){if(x.stato!==s.nome)spostaLead(x.id,s.nome,pi);}};}))),{destra:true});
      }}},I('altro','s')):null]),
    E('div',{class:'mut'},x.business_nome||'Senza attività'),
    E('div',{class:'row w'},[x.valore!=null?E('span',{class:'v',text:euro(x.valore)}):null,E('span',{class:'sp'}),x.followup_scaduto?tag('scaduto '+crm_giornoIt(x.followup),'rosso'):(x.followup?tag(crm_giornoIt(x.followup),x.followup_oggi?'ambra':''):null)])
  ]);
  card.addEventListener('dragstart',function(e){e.dataTransfer.setData('text/plain',String(x.id));e.dataTransfer.effectAllowed='move';card.classList.add('dragging');});
  card.addEventListener('dragend',function(){card.classList.remove('dragging');});
  return card;
}
function crm_kanban(pg,pi,righe,conteggio,info){
  var stati=pi.stati.filter(function(s){return S.o.chiusi||s.categoria==='aperto';});
  // lead in uno stato che la lista non ha piu': compaiono in coda, mai persi
  var noti={};pi.stati.forEach(function(s){noti[s.nome]=1;});
  var orfani=[];righe.forEach(function(x){if(!noti[x.stato]&&orfani.indexOf(x.stato)<0)orfani.push(x.stato);});
  var kb=E('div',{class:'kb',role:'list','aria-label':'Colonne della pipeline'});pg.appendChild(E('div',{class:'b'},kb));
  stati.map(function(s){return s.nome;}).concat(orfani).forEach(function(nome){
    var dello=righe.filter(function(x){return x.stato===nome;}),riep=conteggio[nome];
    var col=E('div',{class:'kc',role:'listitem','data-stato':nome},[E('h3',null,[E('span',{class:'t'},[nome,E('span',{class:'nn',text:riep?riep.n:dello.length})]),E('span',{class:'num',text:riep&&riep.valore!=null&&riep.valore>0?euro(riep.valore):''})])]);
    col.addEventListener('dragover',function(e){if(puo('crmAnagrafica')){e.preventDefault();col.classList.add('over');}});
    col.addEventListener('dragleave',function(){col.classList.remove('over');});
    col.addEventListener('drop',function(e){e.preventDefault();col.classList.remove('over');var id=e.dataTransfer&&e.dataTransfer.getData('text/plain');if(id&&puo('crmAnagrafica')){var orig=righe.filter(function(x){return x.id===id;})[0];if(orig&&orig.stato!==nome)spostaLead(id,nome,pi);}});
    dello.forEach(function(x){col.appendChild(crm_cartaLead(x,pi,info));});
    if(!dello.length)col.appendChild(E('div',{class:'mut tc',text:'Nessun lead'}));
    kb.appendChild(col);
  });
}
function crm_elencoLead(pg,pi,righe){
  var corpo=E('tbody');
  righe.forEach(function(x){
    corpo.appendChild(E('tr',{class:'cl',on:{click:function(){vai('crm/lead/'+enc(x.id));}}},[
      E('td',null,E('b',null,E('a',{class:'rl',href:'#/crm/lead/'+enc(x.id),text:x.nome,on:{click:function(ev){ev.stopPropagation();}}}))),
      E('td',null,tag(x.stato,crm_tonoStato(x.categoria))),
      E('td',null,crm_v(x.business_nome)),
      pi.funzioni.valore?E('td',{class:'num'},x.valore!=null?euro(x.valore):crm_v(null)):null,
      pi.funzioni.followup?E('td',null,x.followup?tag(crm_giornoIt(x.followup),x.followup_scaduto?'rosso':x.followup_oggi?'ambra':''):crm_v(null)):null,
      E('td',null,crm_v(x.assegnato_a))
    ]));
  });
  var tab=E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Lead della pipeline'}),E('thead',null,E('tr',null,[E('th',{scope:'col',text:'Lead'}),E('th',{scope:'col',text:'Stato'}),E('th',{scope:'col',text:'Attività'}),pi.funzioni.valore?E('th',{scope:'col',text:'Valore'}):null,pi.funzioni.followup?E('th',{scope:'col',text:'Promemoria'}):null,E('th',{scope:'col',text:'Assegnato a'})])),corpo]);
  var pn=E('div',{class:'card sp0'},[E('div',{class:'scroll'},tab)]);
  if(!righe.length)pn.appendChild(vuoto(S.o.q?'Nessun lead con questa ricerca':'Nessun lead da mostrare','','crm'));
  pg.appendChild(pn);
}
/** Apre il modulo di un lead nuovo da qualunque pagina (menu Nuovo, palette comandi). */
function nuovoLead(){
  api('/crm/pipeline').then(function(i){
    if(!i.attivo||!i.pipeline.length){avviso('CRM non disponibile: servono ClickUp e le liste dei lead',true);return;}
    modaleLead(i);
  },function(e){
    if(e&&(e.status===502||e.status===503)){avviso('ClickUp non risponde: riprova tra poco.',true);return;}
    fallita(e);
  });
}
/** Nuovo lead: nome, attivita' (obbligatoria), stato iniziale, assegnatario; valore e promemoria se la lista ha i campi. */
function modaleLead(info){
  var o=S.o,pi=info.pipeline.filter(function(x){return x.chiave===(o.pipe||'outreach');})[0]||info.pipeline[0];
  if(!pi)return;
  if(!pi.business.length){avviso('Nessuna attività disponibile per creare un lead',true);return;}
  var pre=S.business&&pi.business.some(function(x){return x.id===S.business;})?S.business:(pi.business.length===1?pi.business[0].id:'');
  var err=E('p',{id:'ld-err',role:'alert',class:'crm-err'});
  var campi=E('div',{class:'campi'},[
    campo('Nome (obbligatorio)',inp('ld-nome','','text',{maxlength:'300','aria-required':'true','aria-describedby':'ld-err'}),'l'),
    campo('Attività (obbligatoria)',sel('ld-bus',pi.business.map(function(x){return [x.id,x.nome];}),pre,pre?null:'Scegli…')),
    campo('Stato',sel('ld-stato',pi.stati.filter(function(s){return s.categoria==='aperto';}).map(function(s){return [s.nome,s.nome];}),pi.stati.length?pi.stati[0].nome:'')),
    pi.funzioni.valore?campo('Valore stimato (€)',inp('ld-val','','number',{min:'0',step:'0.01'})):null,
    pi.funzioni.followup?campo('Promemoria',inp('ld-fu','','date')):null,
    campo('Assegnato a',sel('ld-ass',(info.assegnatari||[]).map(function(x){return [x.valore,x.nome];}),'','Nessuno'))
  ]);
  modale('Nuovo lead in '+pi.nome,E('div',null,[campi,err]),[{testo:'Annulla'},{testo:'Crea',pri:true,fn:function(){
    var b={pipeline:pi.chiave,nome:val('ld-nome'),business:val('ld-bus'),stato:val('ld-stato')};
    if(!b.nome||!b.business){err.textContent='Servono il nome e l’attività.';return;}
    if(pi.funzioni.valore&&val('ld-val'))b.valore=Number(val('ld-val'));
    if(pi.funzioni.followup&&val('ld-fu'))b.followup=val('ld-fu');
    if(val('ld-ass'))b.assegnato_a=val('ld-ass');
    var bt=$('#modale .btn.pri');if(bt){bt.disabled=true;bt.textContent='Creazione…';}
    chiama('POST','/crm/lead',b).then(function(r){chiudiModale();avviso('Lead creato');vai('crm/lead/'+enc(r.id));}).catch(function(e){
      if(bt){bt.disabled=false;bt.textContent='Crea';}
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      crm_mostra(err,e);
    });
  }}]);
}

// ---------------------------------------------------------------- scheda del lead
function schedaLead(id){
  return Promise.all([api('/crm/lead/'+enc(id)),api('/crm/lead/'+enc(id)+'/note'),api('/crm/pipeline')]).then(function(r){
    S.ld={id:id,dati:r[0],note:r[1].note,info:r[2]};
    crm_disegnaLead();
  },function(e){
    if(e&&e.status===404){
      var pg=pagina('Lead non trovato',[btn('Torna alla pipeline',function(){vai('crm/trattative');},'sm','indietro')]);
      pg.appendChild(E('div',{class:'card'},vuoto('Lead non trovato','Non esiste, oppure non è tra i lead della tua attività.','crm')));
      S.tasti=null;return;
    }
    if(crm_errorePipeline('Lead',e))return;
    throw e;
  });
}
function crm_valoreCampo(c){
  if(c.valore==null||c.valore==='')return crm_v(null);
  if(c.tipo==='date')return T(crm_giornoIt(String(c.valore)));
  if(c.tipo==='currency'||c.tipo==='number')return T(c.tipo==='currency'?euro(c.valore):num(c.valore));
  if(c.tipo==='checkbox')return T(c.valore?'Sì':'No');
  // Il link solo per http e https: un valore storico come javascript: o data: resta testo semplice.
  if(c.tipo==='url'){var u=String(c.valore);return /^https?:\/\//i.test(u)?E('a',{href:u,target:'_blank',rel:'noopener noreferrer',text:u}):T(u);}
  return T(String(c.valore));
}
function crm_disegnaLead(){
  var L=S.ld,d=L.dati,pi=L.info.pipeline.filter(function(x){return x.chiave===d.pipeline;})[0];
  var v=$('#vista');v.textContent='';v.removeAttribute('aria-busy');
  var pg=E('div',{class:'pg'});v.appendChild(pg);
  var azioni=[];
  if(puo('crmAnagrafica')&&d.convertibile)azioni.push(btn('Converti in cliente',function(){convertiLead(d,pi);},'pri','utente'));
  if(puo('crmAnagrafica')&&d.contatto.email)azioni.push(btn('Invia email',function(){modaleEmail('lead',d.id,d.nome,d.contatto.email);},'sm','email'));
  if(puo('crmAnagrafica'))azioni.push(E('button',{type:'button',class:'btn sm',id:'crm-modifica',on:{click:function(){modificaLead(d,pi);}}},[I('modifica','s'),'Modifica']));
  pg.appendChild(E('div',{class:'hero'},[
    E('button',{class:'btn ghost ic',type:'button','aria-label':'Torna alla pipeline',on:{click:function(){vai('crm/trattative');}}},I('indietro')),
    av(d.nome,'xl'),
    E('div',null,[E('h1',{text:d.nome}),E('div',{class:'row w'},[tag(d.stato,crm_tonoStato(d.categoria)),E('span',{class:'mut',text:pi?pi.nome:''}),d.business_nome?E('span',{class:'tag blu'},[d.business?puntoBiz(d.business):null,d.business_nome]):null])]),
    E('span',{class:'sp'}),E('div',{class:'row w'},azioni)
  ]));
  if(d.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: si vedono dati di qualche minuto fa.'}));
  var colonne=E('div',{class:'rec'});pg.appendChild(colonne);

  // sinistra: stato, assegnato, promemoria e campi della lista
  var righe=[];
  if(puo('crmAnagrafica')&&pi){
    var s=sel('ld-s',pi.stati.map(function(x){return [x.nome,x.nome];}),d.stato);
    s.addEventListener('change',function(){spostaLead(d.id,s.value,pi);});
    righe.push(['Stato',s]);
  }else righe.push(['Stato',T(d.stato)]);
  if(puo('crmAnagrafica')&&pi){
    var a=sel('ld-a',(L.info.assegnatari||[]).map(function(x){return [x.valore,x.nome];}),d.assegnato_a||'','Nessuno');
    a.addEventListener('change',function(){chiama('PATCH','/crm/lead/'+enc(d.id),{assegnato_a:a.value||null}).then(function(){avviso('Assegnazione aggiornata');carica();}).catch(function(e){fallita(e);carica();});});
    righe.push(['Assegnato a',a]);
  }else righe.push(['Assegnato a',crm_v(d.assegnato_a)]);
  if(pi&&pi.funzioni.valore)righe.push(['Valore',d.valore!=null?T(euro(d.valore)):crm_v(null)]);
  if(pi&&pi.funzioni.followup){
    if(puo('crmScrive')){
      var fu=inp('ld-fu',d.followup||'','date',{'aria-label':'Promemoria'});
      var salva=btn('Salva',function(){chiama('PATCH','/crm/lead/'+enc(d.id),{followup:fu.value||null}).then(function(){avviso('Promemoria aggiornato');aggiornaBadge();carica();}).catch(function(e){fallita(e);carica();});},'sm');
      righe.push(['Promemoria',E('span',{class:'row'},[fu,salva])]);
    }else righe.push(['Promemoria',d.followup?T(crm_giornoIt(d.followup)):crm_v(null)]);
  }
  d.campi.filter(function(c){return !c.ruolo||c.ruolo==='email'||c.ruolo==='telefono';}).forEach(function(c){righe.push([c.nome,crm_valoreCampo(c)]);});
  colonne.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'Informazioni'}),E('div',{class:'b',id:'info-l'},kv(righe))]));

  // destra: note come commenti della task
  var note=E('div',{class:'b'});
  if(!L.note.length)note.appendChild(vuoto('Nessuna nota',puo('crmScrive')?'Scrivi qui sotto la prima.':'Nessuna nota su questo lead.','nota'));
  L.note.forEach(function(n){note.appendChild(E('div',{class:'li'},[av(n.autore||'?'),E('div',{class:'tt'},[E('b',{text:n.autore||'ClickUp'}),E('span',{text:n.quando?data(n.quando):''}),E('div',{class:'nota-c',text:n.testo})])]));});
  var scheda=[E('div',{class:'h'},['Note',E('span',{class:'mut',text:String(L.note.length)})]),note];
  if(puo('crmScrive')){
    var ta=E('textarea',{id:'ld-nota',rows:'3',maxlength:'4000','aria-label':'Nuova nota'});
    scheda.push(E('div',{class:'b'},[ta,E('div',{class:'row'},[E('span',{class:'sp'}),btn('Aggiungi nota',function(){
      var t=ta.value.trim();if(!t){avviso('Scrivi la nota',true);return;}
      chiama('POST','/crm/lead/'+enc(d.id)+'/note',{testo:t}).then(function(){avviso('Nota aggiunta');carica();}).catch(fallita);
    },'sm pri','piu')])]));
  }
  colonne.appendChild(E('div',{class:'card sp0'},scheda));
  S.tasti=null;
}
/** Modifica: nome e tutti i campi della lista, ognuno col controllo del suo tipo (menu con le voci di ClickUp). Si inviano solo i campi cambiati. */
function modificaLead(d,pi){
  var err=E('p',{id:'ld-err',role:'alert',class:'crm-err'});
  var campi=E('div',{class:'campi'},[campo('Nome',inp('lm-nome',d.nome,'text',{maxlength:'300','aria-describedby':'ld-err'}),'l')]);
  d.campi.forEach(function(c,i){
    var id='lm-'+i,ctrl;
    if(c.tipo==='drop_down')ctrl=sel(id,(c.opzioni||[]).map(function(o){return [o.id,o.nome];}),c.opzione_id||'','Nessuno');
    else if(c.tipo==='text')ctrl=E('textarea',{id:id,rows:'4',maxlength:'4000',text:c.valore==null?'':String(c.valore)});
    else if(c.tipo==='checkbox')ctrl=E('input',{type:'checkbox',id:id,checked:c.valore===true});
    else ctrl=inp(id,c.valore==null?'':c.valore,c.tipo==='date'?'date':(c.tipo==='number'||c.tipo==='currency')?'number':c.tipo==='email'?'email':c.tipo==='url'?'url':'text',(c.tipo==='number'||c.tipo==='currency')?{step:'0.01',min:'0'}:{maxlength:'500'});
    ctrl.setAttribute('aria-describedby','ld-err');
    campi.appendChild(campo(c.nome,ctrl,c.tipo==='text'?'l':''));
  });
  modale('Modifica lead',E('div',null,[campi,err]),[{testo:'Annulla'},{testo:'Salva',pri:true,fn:function(){
    var b={},cp={};
    var nome=val('lm-nome');if(nome&&nome!==d.nome)b.nome=nome;
    d.campi.forEach(function(c,i){
      var e=$('#lm-'+i);if(!e)return;
      var nuovo,vecchio;
      if(c.tipo==='checkbox'){nuovo=e.checked;vecchio=c.valore===true;if(nuovo!==vecchio)cp[c.id]=nuovo;return;}
      var t=e.value.trim();
      if(c.tipo==='drop_down'){vecchio=c.opzione_id||'';if(t!==vecchio)cp[c.id]=t===''?null:t;return;}
      if(c.tipo==='number'||c.tipo==='currency'){vecchio=c.valore==null?'':String(c.valore);if(t!==vecchio)cp[c.id]=t===''?null:Number(t);return;}
      vecchio=c.valore==null?'':String(c.valore);
      if(t!==vecchio)cp[c.id]=t===''?null:t;
    });
    if(Object.keys(cp).length)b.campi=cp;
    if(!Object.keys(b).length){chiudiModale();return;}
    var bt=$('#modale .btn.pri');if(bt){bt.disabled=true;bt.textContent='Salvataggio…';}
    chiama('PATCH','/crm/lead/'+enc(d.id),b).then(function(){chiudiModale();avviso('Lead aggiornato');carica();}).catch(function(e){
      if(bt){bt.disabled=false;bt.textContent='Salva';}
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      crm_mostra(err,e);
    });
  }}]);
}
/** Converti in cliente (#144): copia, non sposta. Crea la scheda in CLIENTI (controllo doppioni) e porta il lead nello stato di acquisizione con un commento. */
function convertiLead(d,pi){
  var err=E('p',{id:'cv-err',role:'alert',class:'crm-err'});
  var corpo=E('div',null,[
    E('p',{text:'Si crea la scheda cliente copiando nome, azienda, email e telefono del lead. Il lead resta in questa pipeline, nello stato "'+(pi&&pi.stato_acquisizione?pi.stato_acquisizione:'acquisito')+'", con un commento di conversione.'}),
    d.business?null:campo('Attività del cliente (il lead non ne ha una)',sel('cv-bus',(pi?pi.business:[]).map(function(x){return [x.id,x.nome];}),'','Scegli…')),
    err
  ]);
  modale('Converti in cliente',corpo,[{testo:'Annulla'},{testo:'Converti',pri:true,fn:function(){
    var b={};if(!d.business){b.business=val('cv-bus');if(!b.business){err.textContent='Scegli l’attività del cliente.';return;}}
    var bt=$('#modale .btn.pri');if(bt){bt.disabled=true;bt.textContent='Conversione…';}
    chiama('POST','/crm/lead/'+enc(d.id)+'/converti',b).then(function(r){
      chiudiModale();
      avviso('Cliente creato'+(r.scartati&&r.scartati.length?'. Non copiati (dato non valido): '+r.scartati.join(', '):''));
      vai('crm/clienti/'+enc(r.cliente_task_id));
    }).catch(function(e){
      if(bt){bt.disabled=false;bt.textContent='Converti';}
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      crm_mostra(err,e);
    });
  }}]);
}
/** Email singola a un lead o a un cliente (Brevo transazionale): il testo non si salva, resta solo l'invio; in ClickUp un commento senza dati. */
function modaleEmail(tipo,id,nome,indirizzo){
  var err=E('p',{id:'em-err',role:'alert',class:'crm-err'});
  var corpo=E('div',null,[
    E('p',{class:'mut',text:'Da inviare a '+(indirizzo||'l’indirizzo della scheda')+' con copia nascosta all’amministrazione. Il testo non viene salvato nel portale.'}),
    E('div',{class:'campi'},[campo('Oggetto',inp('em-ogg','','text',{maxlength:'200','aria-describedby':'em-err'}),'l'),campo('Messaggio',E('textarea',{id:'em-txt',rows:'8',maxlength:'8000','aria-describedby':'em-err'}),'l')]),
    err
  ]);
  modale('Email a '+nome,corpo,[{testo:'Annulla'},{testo:'Invia',pri:true,fn:function(){
    var b={oggetto:val('em-ogg'),testo:val('em-txt')};
    if(!b.oggetto||!b.testo){err.textContent='Servono oggetto e messaggio.';return;}
    var bt=$('#modale .btn.pri');if(bt){bt.disabled=true;bt.textContent='Invio…';}
    chiama('POST',(tipo==='lead'?'/crm/lead/':'/clienti/')+enc(id)+'/email',b).then(function(r){
      chiudiModale();avviso(r.commento_scritto===false?'Email inviata. Il commento in ClickUp non si è scritto.':'Email inviata');
      if(tipo==='lead')carica();
    }).catch(function(e){
      // Esito incerto: il pulsante resta spento, per non far partire due volte la stessa email senza averlo deciso.
      if(bt){bt.disabled=Boolean(e&&e.dati&&e.dati.esito_incerto);bt.textContent='Invia';}
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      crm_mostra(err,e);
    });
  }}]);
}

// ---------------------------------------------------------------- da fare (promemoria dei lead)
function dafare(){
  var a=S.a,mie=a.solo_mie!==false;
  return Promise.all([api('/crm/da-fare',{business:bz(),mie:mie?'true':undefined}),api('/crm/pipeline')]).then(function(r){
    var d=r[0],info=r[1];
    var pg=pagina('Da fare',null,'promemoria dei lead '+(mie?'assegnati a te':'di tutti'));
    pg.appendChild(E('div',{class:'row w'},[chipToggle('Solo i miei',mie,function(v){a.solo_mie=v;carica();})]));
    if(d.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: si vedono dati di qualche minuto fa.'}));
    var lista=E('div',{class:'col'}),mostrate=0;
    [['Scaduti',d.scaduti,'rosso'],['Oggi',d.oggi,''],['Prossimi 7 giorni',d.prossimi,'']].forEach(function(g){
      if(!g[1].length)return;mostrate+=g[1].length;
      lista.appendChild(E('div',{class:'gr '+g[2]},[E('h3',null,[E('span',{class:'cap',text:g[0]}),E('span',{class:'nn',text:g[1].length})]),E('div',{class:'card sp0'},E('div',{class:'b'},g[1].map(function(x){
        return E('div',{class:'li'},[
          E('div',{class:'tt'},[E('b',null,E('a',{href:'#/crm/lead/'+enc(x.id),text:x.nome})),E('span',{text:[CRM_PIPE_NOMI[x.pipeline]||x.pipeline,x.stato,x.assegnato_a].filter(Boolean).join(' · ')})]),
          tag(crm_giornoIt(x.followup),x.followup_scaduto?'rosso':x.followup_oggi?'ambra':''),
          puo('crmScrive')?E('span',{class:'row'},[
            btn('Rimanda a domani',function(){chiama('PATCH','/crm/lead/'+enc(x.id),{followup:crm_giornoPiu(1)}).then(function(){avviso('Promemoria rimandato a domani');aggiornaBadge();carica();}).catch(function(e){fallita(e);carica();});},'sm','calendario'),
            btn('Fatto',function(){chiama('PATCH','/crm/lead/'+enc(x.id),{followup:null}).then(function(){avviso('Promemoria tolto');aggiornaBadge();carica();}).catch(function(e){fallita(e);carica();});},'sm','fatto')
          ]):null
        ]);
      })))]));
    });
    if(!mostrate)lista.appendChild(E('div',{class:'card'},vuoto('Niente da fare','I promemoria dei lead (data di follow-up) compaiono qui quando scadono.','attivita')));
    pg.appendChild(lista);
    var senza=info.pipeline.filter(function(x){return !x.funzioni.followup;}).map(function(x){return x.nome;});
    if(senza.length)pg.appendChild(E('p',{class:'mut',text:'Nelle pipeline senza il campo data_followup ('+senza.join(', ')+') i promemoria non sono attivi.'}));
    S.tasti=null;
  }).catch(function(e){if(crm_errorePipeline('Da fare',e))return;throw e;});
}
function duplicati(){
  return api('/clienti-duplicati').then(function(d){
    var pg=pagina('Possibili duplicati',null,'schede con la stessa partita IVA o la stessa email: si uniscono a mano in ClickUp');
    if(!d.duplicati.length){pg.appendChild(E('div',{class:'card'},vuoto('Nessun duplicato','Le schede con la stessa P.IVA o email compaiono qui.','unisci')));return;}
    var l=E('div',{class:'col'});pg.appendChild(l);
    d.duplicati.forEach(function(x){l.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h',text:(x.motivo==='email'?'Stessa email: ':'Stessa partita IVA: ')+x.valore}),E('div',{class:'b'},x.schede.map(function(s){return E('div',{class:'li',tasto:'link',on:{click:function(){vai('crm/clienti/'+enc(s.id));}}},[av(s.nome),E('div',{class:'tt'},E('b',{text:s.nome})),s.businesses.map(function(b){return tag(nomeBiz(b),'blu');})]);}))]));});
    S.tasti=null;
  });
}
`;

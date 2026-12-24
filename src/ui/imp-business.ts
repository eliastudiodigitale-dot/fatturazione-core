// Impostazioni > Business, Utenti e Registro attività (#54.4, #54.5, #58 D10 D11 D12 D14 D15, solo owner). Pezzo U-I2.
// Convenzioni: prefisso imp_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Nuova attività = uno spazio di ClickUp scelto da un elenco con i nomi (#150, #159); l'id si scrive a mano solo se ClickUp non risponde e non si cambia mai dopo la creazione.
// Il colore di un'attività si disegna con un cerchio SVG il cui riempimento è un attributo di presentazione (fill), mai uno stile in linea.
export const IMP_BUSINESS = String.raw`
// ---------------------------------------------------------------- Impostazioni > Business, Utenti, Registro
var IMP_BZ_SPAZIO=/^[0-9]{1,20}$/;
var IMP_BZ_COLORE=/^#[0-9a-fA-F]{6}$/;
var IMP_BZ_RG_PAG=50;
var imp_bz={stato:'attivo',q:'',palette:[],seq:0,tq:0,modificato:false,avvisi:[],celle:{}};
var imp_rg={chi:'',azione:'',oggetto:'',business:'',da:'',a:'',righe:[],totale:0,seq:0};

// ---- parti comuni
/** Caricamento: regione di stato per i lettori di schermo e righe a scheletro (nascoste ai lettori). */
function imp_bz_skel(testo){
  return E('div',{class:'b col','aria-busy':'true'},[E('div',{class:'sr',role:'status',text:testo}),E('div',{class:'skel t','aria-hidden':'true'}),E('div',{class:'skel t','aria-hidden':'true'}),E('div',{class:'skel t','aria-hidden':'true'}),E('div',{class:'skel t','aria-hidden':'true'})]);
}
/** Errore di caricamento dentro il riquadro, con Riprova. Un 401 con rifai_login apre la riautenticazione. */
function imp_bz_errore(box,e,riprova){
  if(e&&e.dati&&e.dati.rifai_login){fallita(e);}
  box.textContent='';
  box.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare i dati. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
/** Pallino dell'attività: il colore scelto (cerchio SVG con fill) oppure, se manca, quello automatico del portale. Decorativo: il nome è sempre scritto accanto. */
function imp_bz_dot(colore,id){
  if(typeof colore==='string'&&IMP_BZ_COLORE.test(colore)){
    var s=S2('svg',{width:10,height:10,viewBox:'0 0 10 10','aria-hidden':'true',focusable:'false'});
    s.appendChild(S2('circle',{cx:5,cy:5,r:5,fill:colore}));
    return s;
  }
  return puntoBiz(id);
}
/** Finestra di conferma: l'azione parte solo dal pulsante principale. 400, 404 e 409 si mostrano nella finestra (regione alert), gli altri errori come avviso. */
function imp_bz_conferma(titolo,corpo,okTesto,azione,dopo){
  var esito=E('div',{role:'alert'}),inCorso=false;
  modale(titolo,E('div',{class:'col'},[corpo,esito]),[{testo:'Annulla'},{testo:okTesto,pri:true,fn:function(){
    if(inCorso)return;
    inCorso=true;esito.textContent='';
    azione().then(function(r){inCorso=false;chiudiModale();dopo(r);}).catch(function(e){
      inCorso=false;
      if(e&&(e.status===409||e.status===400||e.status===404)){
        esito.appendChild(E('div',{class:'err'},[I('allarme'),E('span',null,[E('b',{text:/ultima/.test(e.message||'')?'Ultima attività attiva. ':'Non si può fare. '}),e.message])]));
        dopo(null,e);
      }else fallita(e);
    });
  }}]);
}

// ---------------------------------------------------------------- Business
/** Id scritto a mano (solo se ClickUp non risponde): gli id degli spazi ClickUp sono numeri. */
function imp_bz_valida(id){
  if(id!==null&&!IMP_BZ_SPAZIO.test(id))return {campo:'imp-bz-id',msg:'L’identificativo dello spazio è un numero (solo cifre). Copialo da ClickUp.'};
  return null;
}
/** Scelta del colore: gruppo di pulsanti-campione con ruolo radio, frecce per spostarsi, un solo punto di Tab. valore() dà il colore scelto ('' = automatico). */
function imp_bz_colori(palette,corrente){
  var voci=[''].concat(palette),bt=[],mk=[],g=E('div',{class:'row w',role:'radiogroup','aria-label':'Colore dell’attività'});
  var ix=Math.max(0,voci.indexOf(corrente||'')),scelto=voci[ix];
  function scegli(i){
    scelto=voci[i];
    bt.forEach(function(b,j){var on=j===i;b.setAttribute('aria-checked',on?'true':'false');b.setAttribute('tabindex',on?'0':'-1');b.classList.toggle('pri',on);mk[j].hidden=!on;});
  }
  voci.forEach(function(c,i){
    var m=E('span',{hidden:true},I('fatto','s'));
    var b=E('button',{type:'button',class:'btn sm',role:'radio','aria-checked':'false',tabindex:'-1','aria-label':c?'Colore '+i+' di '+palette.length+': '+c:'Automatico, colore scelto dal portale'},[c?imp_bz_dot(c):'Automatico',m]);
    b.addEventListener('click',function(){scegli(i);});
    b.addEventListener('keydown',function(ev){
      var n=voci.length,k=ev.key,j=-1;
      if(k==='ArrowRight'||k==='ArrowDown')j=(i+1)%n;
      else if(k==='ArrowLeft'||k==='ArrowUp')j=(i+n-1)%n;
      else if(k==='Home')j=0;
      else if(k==='End')j=n-1;
      if(j<0)return;
      ev.preventDefault();scegli(j);bt[j].focus();
    });
    bt.push(b);mk.push(m);g.appendChild(b);
  });
  scegli(ix);
  return {nodo:g,valore:function(){return scelto;}};
}
/** Nuova attività (x nullo) o modifica. Per una nuova attività si legge prima l'elenco degli spazi di ClickUp: il ripiego sull'id scritto a mano c'è solo se il servizio dice disponibile=false (ClickUp non collegato o in guasto); ogni altro errore (anche un 502 per un rifiuto di ClickUp) va a fallita. */
function imp_bz_modale(x,c){
  if(x)return imp_bz_form(x,c,null);
  return api('/impostazioni/spazi-clickup').then(function(d){imp_bz_form(null,c,d);}).catch(fallita);
}
/** Il modulo. Nuova attività: menu degli spazi (nome visibile, valore = id) oppure, senza ClickUp, il campo dell'id con un avviso. Modifica: solo il colore, l'identificativo non cambia. Gli errori 400, 404, 409 e 422 del servizio compaiono nella finestra. */
function imp_bz_form(x,c,sp){
  var nuovo=!x,esito=E('div',{role:'alert'}),inCorso=false;
  var daElenco=nuovo&&sp&&sp.disponibile===true;
  var scelta=null,id=null,aiutoId=null;
  var guida='L’identificativo dello spazio non si può cambiare dopo la creazione.';
  if(daElenco){
    scelta=sel('imp-bz-spazio',sp.spazi.map(function(s){return [s.id,s.nome||s.id];}),'','Scegli uno spazio');
    scelta.setAttribute('aria-describedby','imp-bz-id-h');
    aiutoId=E('div',{class:'mut',id:'imp-bz-id-h','aria-live':'polite',text:sp.spazi.length?guida:'Non ci sono spazi da aggiungere: tutti quelli del workspace sono già registrati (lo spazio P.Iva è il centro comune, non un’attività).'});
    scelta.addEventListener('change',function(){
      scelta.setAttribute('aria-invalid','false');
      aiutoId.textContent=scelta.value?'Identificativo dello spazio: '+scelta.value+'. '+guida:guida;
    });
  }else if(nuovo){
    id=E('input',{type:'text',id:'imp-bz-id',value:'',maxlength:'20',inputmode:'numeric',placeholder:'id dello spazio ClickUp',autocomplete:'off',spellcheck:'false','aria-describedby':'imp-bz-id-h'});
    var guidaManuale='Solo cifre: l’id dello spazio si legge dall’indirizzo di ClickUp. '+guida;
    aiutoId=E('div',{class:'mut',id:'imp-bz-id-h','aria-live':'polite',text:guidaManuale});
    id.addEventListener('input',function(){
      var v=id.value.trim(),male=v!==''&&!IMP_BZ_SPAZIO.test(v);
      id.setAttribute('aria-invalid',male?'true':'false');
      aiutoId.textContent=male?'L’identificativo non è valido: solo cifre.':guidaManuale;
    });
    id.addEventListener('keydown',function(ev){if(ev.key==='Enter'){ev.preventDefault();var ok=$('#modale .az2 .pri');if(ok)ok.click();}});
  }
  var col=imp_bz_colori(imp_bz.palette,x?x.colore:'');
  var avv=nuovo&&!daElenco?E('div',{class:'row w',role:'status'},[I('attenzione','s'),E('span',{text:sp&&sp.motivo==='clickup_non_configurato'?'ClickUp non è collegato: l’elenco degli spazi non c’è e l’id non può essere controllato.':'ClickUp non risponde: l’elenco degli spazi non c’è e l’id non può essere controllato. Riprova più tardi, oppure scrivi l’id a mano.'})]):null;
  var corpo=E('div',{class:'col'},[
    avv,
    nuovo?E('div',{class:'col'},[campo(daElenco?'Spazio di ClickUp':'Identificativo dello spazio',daElenco?scelta:id),aiutoId]):kv([['Attività',nomeBiz(x.id)],['Identificativo',E('code',{text:x.id})]]),
    E('div',{class:'col'},[E('div',{class:'cap',text:'Colore'}),col.nodo]),
    esito
  ]);
  function mostra(msg,campoId){
    esito.textContent='';
    esito.appendChild(E('div',{class:'err'},[I('allarme'),E('span',{text:msg})]));
    var f=campoId?$('#'+campoId):null;if(f){f.setAttribute('aria-invalid','true');f.focus();}
  }
  modale(nuovo?'Nuova attività':'Modifica attività',corpo,[{testo:'Annulla'},{testo:nuovo?'Crea attività':'Salva modifiche',pri:true,fn:function(){
    if(inCorso)return;
    var cv=col.valore();
    esito.textContent='';
    var rich;
    if(nuovo){
      var idv=daElenco?scelta.value:id.value.trim();
      if(daElenco&&!idv){mostra('Scegli lo spazio di ClickUp da registrare come attività.','imp-bz-spazio');return;}
      var err=daElenco?null:imp_bz_valida(idv);
      if(err){mostra(err.msg,err.campo);return;}
      var b={id:idv};if(cv)b.colore=cv;
      rich=chiama('POST','/impostazioni/business',b);
    }else{
      var cambi={};
      if((cv||null)!==(x.colore||null))cambi.colore=cv||null;
      if(!Object.keys(cambi).length){chiudiModale();avviso('Nessuna modifica da salvare');return;}
      rich=chiama('PATCH','/impostazioni/business/'+enc(x.id),cambi);
    }
    inCorso=true;
    rich.then(function(r){
      inCorso=false;chiudiModale();imp_bz_fatto(c,nuovo?'Attività creata':'Modifiche salvate',[]);
      // Subito dopo la creazione si mostra cosa resta da compilare in ClickUp e nel portale.
      if(nuovo&&r&&r.business)imp_bz_config(r.business.id,true);
    }).catch(function(e){
      inCorso=false;
      if(e&&(e.status===409||e.status===400||e.status===404||e.status===422))mostra(e.message,null);
      else fallita(e);
    });
  }}]);
}
// ---------------------------------------------------------------- Configurazione: cosa resta da compilare
var IMP_BZ_VOCI={
  nome:'Spazio in ClickUp',
  lista_progetti:'Lista dei progetti (Proforme)',
  business_clienti:'Voce nel campo Business: Clienti',
  business_documenti:'Voce nel campo Business: Proforme e fatture',
  business_preclienti:'Voce nel campo Business: CRM, pre-clienti B2B',
  business_outreach:'Voce nel campo Business: CRM, lead outreach',
  sla:'Regole SLA dei ticket',
  colore:'Colore nel portale'
};
/** Nomi brevi per dire nella tabella cosa manca. */
var IMP_BZ_BREVI={nome:'spazio ClickUp',lista_progetti:'lista progetti',business_clienti:'voce Business in Clienti',business_documenti:'voce Business in Proforme e fatture',business_preclienti:'voce Business in pre-clienti',business_outreach:'voce Business in lead',sla:'SLA',colore:'colore'};
var IMP_BZ_MANCANTI=['spazio_non_trovato','voce_mancante','campo_mancante','da_scegliere'];
/** Etichetta e tono dello stato di una voce: sempre scritto a parole, il colore da solo non basta. */
function imp_bz_stato(v){
  var m={ok:['Fatto','verde'],scelta:['Scelta','verde'],nessuna:['Nessuna lista','verde'],da_scegliere:['Da scegliere','ambra'],voce_mancante:['Voce mancante','ambra'],campo_mancante:['Campo mancante','ambra'],spazio_non_trovato:['Spazio non trovato','rosso'],non_verificabile:['Non verificabile',''],predefiniti:['Valori di partenza',''],automatico:['Automatico','']};
  return m[v.stato]||[v.stato,''];
}
/** Che cosa fare per una voce, e dove (azione = pagina di Impostazioni da aprire). Solo testo: mai valori di ClickUp oltre al nome dello spazio. */
function imp_bz_aiuto(v,d){
  var n=d.nome||nomeBiz(d.id),k=v.chiave,s=v.stato;
  if(k==='nome')return {testo:s==='ok'?n:s==='spazio_non_trovato'?'Lo spazio non risulta più nel workspace di ClickUp: controlla che esista.':'ClickUp non risponde o non è collegato: riprova più tardi.'};
  if(k==='lista_progetti')return s==='da_scegliere'?{testo:'Scegli la lista dei progetti dell’attività, oppure “nessuna”, in Impostazioni > Proforme.',azione:'proforme',etichetta:'Apri Proforme'}:{testo:s==='scelta'?'Lista scelta (id '+v.lista+').':'L’attività non ha una lista di progetti (scelta esplicita).'};
  if(k==='sla')return {testo:s==='ok'?'Le regole dell’attività sono impostate.':'Valgono i valori di partenza. Imposta regole proprie se servono.',azione:s==='ok'?null:'sla',etichetta:'Apri SLA'};
  if(k==='colore')return {testo:s==='ok'?'Colore scelto.':'Il portale ne assegna uno automatico; si cambia con Modifica.'};
  if(s==='ok')return {testo:'La voce “'+n+'” c’è nel campo Business.'};
  if(s==='voce_mancante')return {testo:'In ClickUp, nel campo Business di questa lista, aggiungi la voce “'+n+'”.'};
  if(s==='campo_mancante')return {testo:'Questa lista in ClickUp non ha il campo a tendina “Business”: crealo e aggiungi la voce “'+n+'”.'};
  return {testo:'Non riesco a leggere questa lista da ClickUp: riprova più tardi.'};
}
function imp_bz_riepilogo_testo(d){
  if(d.esito==='completa')return 'Tutto compilato.';
  if(d.esito==='da_completare')return d.da_completare===1?'Da completare: 1 voce.':'Da completare: '+d.da_completare+' voci.';
  return 'Non verificabile: ClickUp non risponde o non è collegato.';
}
function imp_bz_config_corpo(d){
  var voci=d.voci.map(function(v){
    var st=imp_bz_stato(v),ai=imp_bz_aiuto(v,d),k=[tag(st[0],st[1]),E('b',{text:IMP_BZ_VOCI[v.chiave]||v.chiave}),v.obbligatoria?null:E('span',{class:'mut',text:'(facoltativo)'})];
    var riga=[E('div',{class:'row w'},k),E('div',{class:'mut',text:ai.testo})];
    if(ai.azione)riga.push(E('div',null,btn(ai.etichetta,function(){chiudiModale();vai('impostazioni/'+ai.azione);},'sm')));
    return E('li',null,E('div',{class:'col'},riga));
  });
  return E('div',{class:'col'},[E('p',{role:'status',text:imp_bz_riepilogo_testo(d)}),E('ul',null,voci),E('p',{class:'mut',text:'ClickUp si rilegge ogni 3 minuti.'})]);
}
/** Finestra con la checklist dell'attività, letta al momento. nuova = appena creata. */
function imp_bz_config(id,nuova){
  return api('/impostazioni/business/'+enc(id)+'/configurazione').then(function(r){
    var d=r.configurazione;
    modale((nuova?'Attività creata: ':'Configurazione di ')+(d.nome||nomeBiz(id)),imp_bz_config_corpo(d),[{testo:'Chiudi'}]);
  }).catch(fallita);
}
/** Dopo una modifica riuscita: avviso, invito a ricaricare il portale (i selettori delle attività si leggono all'avvio) e lista aggiornata. */
function imp_bz_fatto(c,msg,avvisi){
  imp_bz.modificato=true;imp_bz.avvisi=avvisi||[];
  avviso(msg);
  imp_bz_banner(c.avv);
  imp_bz_lista(c);
}
function imp_bz_banner(avv){
  avv.textContent='';
  if(!imp_bz.modificato)return;
  var kids=[E('div',{class:'row w'},[I('attenzione','s'),E('span',{text:'Ricarica il portale per aggiornare i selettori delle attività'}),E('span',{class:'sp'}),btn('Ricarica il portale',function(){location.reload();},'pri sm','riapri')])];
  if(imp_bz.avvisi.length)kids.push(E('ul',null,imp_bz.avvisi.map(function(t){return E('li',{text:t});})));
  avv.appendChild(E('div',{class:'card'},E('div',{class:'b col'},kids)));
}
/** Archiviare: prima si legge il dettaglio (conteggi e avvisi), poi si chiede conferma; la richiesta di archiviazione parte solo dopo. */
function imp_bz_archivia(x,c){
  return api('/impostazioni/business/'+enc(x.id)).then(function(d){
    var b=d.business,av=d.avvisi_archiviazione||[];
    var corpo=E('div',{class:'col'},[
      E('p',{text:'“'+nomeBiz(b.id)+'” non comparirà più nei selettori né tra le attività per i nuovi inserimenti. Nulla viene cancellato: i documenti emessi restano.'}),
      kv([['Documenti',num(b.documenti)]]),
      av.length?E('div',null,[E('div',{class:'cap',text:'Da sapere'}),E('ul',null,av.map(function(t){return E('li',{text:t});}))]):null,
      E('p',{class:'mut',text:'Si può ripristinare quando vuoi dalla scheda Archiviate.'})
    ]);
    imp_bz_conferma('Archiviare l’attività?',corpo,'Archivia attività',function(){return chiama('POST','/impostazioni/business/'+enc(b.id)+'/archivia');},function(r,e){
      if(e)imp_bz_lista(c);
      else imp_bz_fatto(c,'Attività archiviata',r&&r.avvisi?r.avvisi:[]);
    });
  }).catch(fallita);
}
function imp_bz_ripristina(x,c){
  imp_bz_conferma('Ripristinare l’attività?',E('p',{text:'“'+nomeBiz(x.id)+'” torna nei selettori e tra le attività per i nuovi inserimenti.'}),'Ripristina attività',function(){return chiama('POST','/impostazioni/business/'+enc(x.id)+'/ripristina');},function(r,e){
    if(e)imp_bz_lista(c);
    else imp_bz_fatto(c,'Attività ripristinata',[]);
  });
}
/** Cella "Configurazione" di un'attività attiva: finché il riepilogo non arriva dice che sta controllando; poi un'etichetta a parole e il pulsante con la checklist. */
function imp_bz_cella(x){
  var cella=E('td',null,E('span',{class:'mut',text:'Controllo in corso'}));
  imp_bz.celle[x.id]=cella;
  return cella;
}
function imp_bz_riempi(cella,x,d){
  cella.textContent='';
  if(!d){cella.appendChild(E('span',{class:'mut',text:'Non disponibile'}));return;}
  var tono=d.esito==='completa'?'verde':d.esito==='da_completare'?'ambra':'';
  var voci=d.voci||[],nomi=function(l){return l.map(function(v){return IMP_BZ_BREVI[v.chiave]||v.chiave;}).join(', ');};
  var manca=voci.filter(function(v){return v.obbligatoria&&IMP_BZ_MANCANTI.indexOf(v.stato)>=0;});
  var facoltative=voci.filter(function(v){return !v.obbligatoria&&v.stato!=='ok';});
  var testo=d.esito==='completa'?'Completa':d.esito==='da_completare'?(manca.length?'Manca: '+nomi(manca):'Da completare ('+d.da_completare+')'):'Non verificabile';
  var b=btn('Vedi',function(){imp_bz_config(x.id,false);},'sm');
  b.setAttribute('aria-label','Configurazione di '+nomeBiz(x.id)+': '+testo);
  cella.appendChild(E('span',{class:'row w'},[tag(testo,tono),b]));
  if(facoltative.length)cella.appendChild(E('div',{class:'mut',text:'Facoltativi: '+nomi(facoltative)}));
}
function imp_bz_riga(x,c){
  var att=x.stato==='attivo';
  var mod=btn('Modifica',function(){imp_bz_modale(x,c);},'sm');mod.setAttribute('aria-label','Modifica '+nomeBiz(x.id));
  var az=att?btn('Archivia',function(){imp_bz_archivia(x,c);},'sm rosso'):btn('Ripristina',function(){imp_bz_ripristina(x,c);},'sm');
  az.setAttribute('aria-label',(att?'Archivia ':'Ripristina ')+nomeBiz(x.id));
  return E('tr',null,[
    E('td',null,E('span',{class:'row'},[imp_bz_dot(x.colore,x.id),E('b',{text:nomeBiz(x.id)}),nomeBiz(x.id)!==x.id?E('code',{class:'mut',text:x.id}):null])),
    E('td',null,E('span',{class:'dot'+(att?' verde':''),text:att?'Attiva':'Archiviata'})),
    att?imp_bz_cella(x):E('td',{class:'mut',text:'-'}),
    E('td',{class:'n num',text:num(x.documenti)}),
    E('td',{class:'mut nb',text:data(x.aggiornato_il)}),
    E('td',{class:'nb'},E('span',{class:'row'},[mod,az]))
  ]);
}
function imp_bz_tabella(righe,c){
  imp_bz.celle={};
  if(!righe.length)return vuoto('Nessuna attività',imp_bz.q?'Nessun risultato per questa ricerca.':imp_bz.stato==='archiviato'?'Non ci sono attività archiviate.':'Crea la prima attività con “Nuova attività”.','azienda');
  var tb=E('tbody');
  righe.forEach(function(x){tb.appendChild(imp_bz_riga(x,c));});
  var num0=['Documenti'];
  var testa=['Attività','Stato','Configurazione'].map(function(h){return E('th',{scope:'col',text:h});}).concat(num0.map(function(h){return E('th',{scope:'col',class:'n',text:h});}),[E('th',{scope:'col',text:'Ultima modifica'}),E('th',{scope:'col',text:'Azioni'})]);
  return E('div',{class:'scroll'},E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Attività'}),E('thead',null,E('tr',null,testa)),tb]));
}
/** Cosa resta da compilare per tutte le attività attive, con una sola richiesta (ClickUp con la sua cache di 3 minuti). Un errore non rompe l'elenco: le celle dicono "Non disponibile". */
function imp_bz_riepilogo(righe,n){
  if(!righe.some(function(x){return x.stato==='attivo';}))return;
  api('/impostazioni/business-configurazione').then(function(d){
    if(n!==imp_bz.seq)return;
    var per={};
    (d.attivita||[]).forEach(function(a){per[a.id]=a;});
    righe.forEach(function(x){var cella=imp_bz.celle[x.id];if(cella)imp_bz_riempi(cella,x,per[x.id]);});
  }).catch(function(){
    if(n!==imp_bz.seq)return;
    righe.forEach(function(x){var cella=imp_bz.celle[x.id];if(cella)imp_bz_riempi(cella,x,null);});
  });
}
function imp_bz_lista(c,silenzioso){
  var n=++imp_bz.seq;
  if(!silenzioso||!c.lista.firstChild){c.lista.textContent='';c.lista.appendChild(imp_bz_skel('Caricamento delle attività in corso'));}
  return api('/impostazioni/business',{stato:imp_bz.stato,q:imp_bz.q}).then(function(d){
    if(n!==imp_bz.seq)return;
    imp_bz.palette=d.palette||[];
    uniNomiBiz(d.nomi_business);
    c.nuova.removeAttribute('disabled');
    c.lista.textContent='';
    c.lista.appendChild(imp_bz_tabella(d.business,c));
    c.esito.textContent=d.business.length===1?'1 attività':d.business.length+' attività';
    imp_bz_riepilogo(d.business,n);
  }).catch(function(e){if(n!==imp_bz.seq)return;imp_bz_errore(c.lista,e,function(){imp_bz_lista(c);});});
}
function imp_business(corpo){
  var c={avv:E('div',{class:'col','aria-live':'polite'}),lista:E('div'),esito:E('span',{class:'mut',role:'status','aria-live':'polite'}),nuova:null};
  c.nuova=btn('Nuova attività',function(){imp_bz_modale(null,c);},'pri sm','piu');
  c.nuova.setAttribute('disabled','');
  var q=E('input',{type:'search',id:'imp-bz-q',value:imp_bz.q,placeholder:'Cerca per id','aria-label':'Cerca attività',autocomplete:'off'});
  q.addEventListener('input',function(){clearTimeout(imp_bz.tq);imp_bz.tq=setTimeout(function(){imp_bz.q=q.value.trim();imp_bz_lista(c,true);},300);});
  q.addEventListener('keydown',function(ev){if(ev.key==='Enter'){ev.preventDefault();clearTimeout(imp_bz.tq);imp_bz.q=q.value.trim();imp_bz_lista(c,true);}});
  var chip=[['attivo','Attive'],['archiviato','Archiviate'],['','Tutte']].map(function(o){
    var b=E('button',{type:'button',class:'fchip'+(imp_bz.stato===o[0]?' on':''),'aria-pressed':imp_bz.stato===o[0]?'true':'false',text:o[1]});
    b.addEventListener('click',function(){
      imp_bz.stato=o[0];
      chip.forEach(function(x){var on=x===b;x.classList.toggle('on',on);x.setAttribute('aria-pressed',on?'true':'false');});
      imp_bz_lista(c,true);
    });
    return b;
  });
  corpo.appendChild(c.avv);
  corpo.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},['Attività',E('span',{class:'sp'}),c.esito,c.nuova]),
    E('div',{class:'fbar',role:'group','aria-label':'Filtri delle attività'},chip.concat([q])),
    c.lista
  ]));
  imp_bz_banner(c.avv);
  return imp_bz_lista(c);
}

// ---------------------------------------------------------------- Utenti (sola lettura: ruoli e MFA si gestiscono su Keycloak, #58 D10)
/** Il link alla console compare solo se il servizio ha un indirizzo https impostato; altrimenti resta il testo che spiega dove si gestiscono ruoli e MFA. */
function imp_ut_keycloak(gk){
  var url=gk&&typeof gk.url==='string'?gk.url:'';
  if(/^https:\/\//i.test(url)){
    return E('a',{class:'btn sm',href:url,target:'_blank',rel:'noopener noreferrer'},[I('apri','s'),(gk&&gk.etichetta)||'Gestisci su Keycloak',E('span',{class:'sr',text:' (si apre in una nuova scheda)'})]);
  }
  return null;
}
function imp_ut_filtra(utenti,q){
  var t=String(q||'').trim().toLowerCase();
  if(!t)return utenti;
  return utenti.filter(function(u){return [u.sub,(u.ruoli||[]).join(' '),(u.business||[]).join(' '),(u.business||[]).map(function(b){return nomeBiz(b);}).join(' ')].join(' ').toLowerCase().indexOf(t)>=0;});
}
function imp_ut_tabella(utenti){
  if(!utenti.length)return vuoto('Nessun utente','Nessun utente corrisponde alla ricerca, oppure nessuno ha ancora effettuato l’accesso.','utente');
  var tb=E('tbody');
  utenti.forEach(function(u){
    var tutte=!u.business||u.business.length===0||u.business.indexOf('*')>=0;
    tb.appendChild(E('tr',null,[
      E('td',null,E('span',{class:'cm'},[av(u.sub),E('span',null,E('b',{text:u.sub}))])),
      E('td',null,(u.ruoli||[]).length?u.ruoli.map(function(r){return tag(r,'blu');}):E('span',{class:'mut',text:'Nessun ruolo'})),
      E('td',null,tutte?tag('Tutte le attività'):u.business.map(function(b){return E('span',{class:'tag'},[puntoBiz(b),nomeBiz(b)]);})),
      E('td',{class:'mut nb'},u.ultimo_accesso?E('time',{datetime:u.ultimo_accesso,title:data(u.ultimo_accesso),text:fa(u.ultimo_accesso)}):'Mai')
    ]));
  });
  return E('div',{class:'scroll'},E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Utenti con accesso al portale'}),E('thead',null,E('tr',null,['Utente','Ruoli','Attività','Ultimo accesso'].map(function(h){return E('th',{scope:'col',text:h});}))),tb]));
}
function imp_ut_carica(c){
  c.lista.textContent='';c.lista.appendChild(imp_bz_skel('Caricamento degli utenti in corso'));
  return api('/impostazioni/utenti').then(function(d){
    c.dati=d.utenti||[];
    var kc=imp_ut_keycloak(d.gestione_keycloak);
    c.kc.textContent='';
    if(kc)c.kc.appendChild(kc);
    c.nota.textContent=kc?'Ruoli e MFA si gestiscono su Keycloak.':'Ruoli e MFA si gestiscono su Keycloak (indirizzo della console non impostato).';
    imp_ut_disegna(c);
  }).catch(function(e){imp_bz_errore(c.lista,e,function(){imp_ut_carica(c);});});
}
function imp_ut_disegna(c){
  var v=imp_ut_filtra(c.dati,c.q.value);
  c.lista.textContent='';c.lista.appendChild(imp_ut_tabella(v));
  c.esito.textContent=v.length===1?'1 utente':v.length+' utenti';
}
function imp_utenti(corpo){
  var c={dati:[],lista:E('div'),kc:E('span'),nota:E('div',{class:'mut'}),esito:E('span',{class:'mut',role:'status','aria-live':'polite'}),q:E('input',{type:'search',id:'imp-ut-q',placeholder:'Cerca per utente, ruolo o attività','aria-label':'Cerca utenti',autocomplete:'off'})};
  c.q.addEventListener('input',function(){imp_ut_disegna(c);});
  corpo.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},['Utenti',E('span',{class:'sp'}),c.esito,c.kc]),
    E('div',{class:'b col'},c.nota),
    E('div',{class:'fbar'},c.q),
    c.lista
  ]));
  return imp_ut_carica(c);
}

// ---------------------------------------------------------------- Registro attività (#58 D12)
function imp_rg_param(){return {chi:imp_rg.chi,azione:imp_rg.azione,oggetto:imp_rg.oggetto,business:imp_rg.business,da:imp_rg.da,a:imp_rg.a};}
/** Una pagina del registro: parte da dove sono arrivate le righe già mostrate. Se nel frattempo i filtri sono cambiati (seq) la risposta si scarta. */
function imp_rg_pagina(){
  var n=imp_rg.seq;
  return api('/impostazioni/audit',Object.assign(imp_rg_param(),{limite:IMP_BZ_RG_PAG,offset:imp_rg.righe.length})).then(function(d){
    if(n!==imp_rg.seq)return null;
    imp_rg.totale=d.totale;imp_rg.righe=imp_rg.righe.concat(d.voci);
    return d;
  });
}
function imp_rg_testo(v){
  var t=v==null?'-':typeof v==='string'?v:typeof v==='object'?JSON.stringify(v):String(v);
  return t.length>4000?t.slice(0,4000)+'…':t;
}
/** Coppie chiave/valore dei dettagli: solo testo (mai HTML), anche per valori annidati. */
function imp_rg_dettagli(d){
  if(d==null||d==='')return [];
  if(typeof d!=='object'||Array.isArray(d))return [['Dettagli',imp_rg_testo(d)]];
  return Object.keys(d).map(function(k){return [k,imp_rg_testo(d[k])];});
}
function imp_rg_tono(azione){
  if(/segreto|revoc|archiv|esport|rifiut|blocc/.test(azione||''))return /archiv|revoc|rifiut|blocc/.test(azione)?'rosso':'ambra';
  return '';
}
function imp_rg_riga(c,v){
  var det=imp_rg_dettagli(v.dettagli),idd='imp-rg-d'+v.id,tr2=null,bt=null;
  var celle=[
    E('td',{class:'nb'},E('time',{datetime:v.quando,text:data(v.quando)})),
    E('td',null,[E('b',{text:v.chi_nome||v.chi}),v.chi_nome?E('div',{class:'mut'},E('code',{text:v.chi})):null]),
    E('td',{text:v.ruolo||'-'}),
    E('td',null,tag(v.azione,imp_rg_tono(v.azione))),
    E('td',{text:v.oggetto||'-'}),
    E('td',null,v.business?E('span',{class:'nb'},[puntoBiz(v.business),nomeBiz(v.business)]):'-'),
    E('td',null,E('code',{text:v.rete||'-'}))
  ];
  if(det.length){
    var nome=v.azione+(v.oggetto?' su '+v.oggetto:'');
    var etich=function(aperto){return (aperto?'Nascondi i dettagli: ':'Dettagli: ')+nome;};
    bt=E('button',{type:'button',class:'btn sm','aria-expanded':'false','aria-controls':idd,'aria-label':etich(false),text:'Dettagli'});
    bt.addEventListener('click',function(){
      var apri=tr2.hidden;
      if(apri&&!tr2.firstChild)tr2.appendChild(E('td',{colspan:'8'},kv(det)));
      tr2.hidden=!apri;
      bt.setAttribute('aria-expanded',apri?'true':'false');bt.setAttribute('aria-label',etich(apri));bt.textContent=apri?'Nascondi':'Dettagli';
    });
    tr2=E('tr',{id:idd,hidden:true});
    celle.push(E('td',null,bt));
  }else celle.push(E('td',{class:'mut',text:'-'}));
  var tr=E('tr',{tabindex:'-1'},celle);
  c.tb.appendChild(tr);
  if(tr2)c.tb.appendChild(tr2);
  return tr;
}
function imp_rg_aggiorna(c){
  var n=imp_rg.righe.length;
  c.n.textContent=n?'Mostrate '+num(n)+' di '+num(imp_rg.totale):'Nessuna voce';
  var resta=imp_rg.totale-n;
  c.piu.hidden=resta<=0;
  if(resta>0)c.piuBt.textContent='Carica altri ('+num(resta)+')';
}
function imp_rg_altri(c){
  if(c.occupato)return;
  c.occupato=true;c.piuBt.setAttribute('aria-disabled','true');
  imp_rg_pagina().then(function(d){
    c.occupato=false;c.piuBt.removeAttribute('aria-disabled');
    if(!d)return;
    var primo=null;
    d.voci.forEach(function(v){var b=imp_rg_riga(c,v);if(!primo)primo=b;});
    var avevaFuoco=document.activeElement===c.piuBt;
    imp_rg_aggiorna(c);
    if(avevaFuoco&&c.piu.hidden&&primo)primo.focus(); // il pulsante sparisce: il fuoco va sulla prima riga nuova, sempre presente
  }).catch(function(e){c.occupato=false;c.piuBt.removeAttribute('aria-disabled');fallita(e);});
}
function imp_rg_chips(c){
  c.chips.textContent='';
  [['chi','Chi'],['azione','Azione'],['oggetto','Oggetto'],['business','Attività'],['da','Dal'],['a','Al']].forEach(function(f){
    if(!imp_rg[f[0]])return;
    c.chips.appendChild(chipRimovibile(f[1],imp_rg[f[0]],function(){imp_rg[f[0]]='';c.campi[f[0]].value='';imp_rg_cerca(c);}));
  });
}
function imp_rg_cerca(c){
  var n=++imp_rg.seq;
  imp_rg.righe=[];imp_rg.totale=0;c.occupato=false;
  c.lista.textContent='';c.lista.appendChild(imp_bz_skel('Caricamento del registro in corso'));
  c.piu.hidden=true;c.n.textContent='';
  imp_rg_chips(c);
  return imp_rg_pagina().then(function(d){
    if(!d)return;
    c.lista.textContent='';
    if(!d.voci.length){c.n.textContent='Nessuna voce';c.lista.appendChild(vuoto('Nessuna voce nel registro',(imp_rg.chi||imp_rg.azione||imp_rg.oggetto||imp_rg.business||imp_rg.da||imp_rg.a)?'Nessuna azione registrata corrisponde ai filtri: prova a toglierne qualcuno.':'Le azioni su impostazioni, segreti e attività compaiono qui appena avvengono.','documento'));return;}
    c.tb=E('tbody');
    d.voci.forEach(function(v){imp_rg_riga(c,v);});
    c.lista.appendChild(E('div',{class:'scroll'},E('table',{class:'tbl'},[E('caption',{class:'sr',text:'Registro delle attività'}),E('thead',null,E('tr',null,['Quando','Chi','Ruolo','Azione','Oggetto','Attività','Rete','Dettagli'].map(function(h){return E('th',{scope:'col',text:h});}))),c.tb])));
    imp_rg_aggiorna(c);
  }).catch(function(e){if(n!==imp_rg.seq)return;imp_bz_errore(c.lista,e,function(){imp_rg_cerca(c);});});
}
/** Esporta con i filtri applicati (non con quelli scritti ma non ancora applicati). L'accesso recente lo chiede il servizio: su 401 si apre la riautenticazione. */
function imp_rg_esporta(){
  return scaricaSicuro('/impostazioni/audit/export',imp_rg_param(),'registro-attivita-'+new Date().toISOString().slice(0,10)+'.csv').then(function(){avviso('Esportazione scaricata');}).catch(fallita);
}
function imp_registro(corpo){
  var c={tb:null,occupato:false,campi:{},lista:E('div'),chips:E('div',{class:'row w'}),n:E('span',{class:'mut',role:'status','aria-live':'polite'}),piuBt:null,piu:null};
  function campoTesto(k,etichetta,ph){var i=E('input',{type:'text',id:'imp-rg-'+k,value:imp_rg[k],maxlength:'200',placeholder:ph,autocomplete:'off'});c.campi[k]=i;return campo(etichetta,i);}
  var opz=(S.opz&&S.opz.business||[]).slice();
  var bus=sel('imp-rg-business',opz.map(function(b){return [b,nomeBiz(b)];}),imp_rg.business,'Tutte le attività');
  c.campi.business=bus;
  function aggiungiOpz(ids){ids.forEach(function(b){if(b&&opz.indexOf(b)<0){opz.push(b);bus.appendChild(E('option',{value:b,text:nomeBiz(b)}));}});bus.value=imp_rg.business;}
  if(imp_rg.business)aggiungiOpz([imp_rg.business]);
  api('/impostazioni/business').then(function(d){uniNomiBiz(d.nomi_business);aggiungiOpz((d.business||[]).filter(function(x){return x.stato==='attivo';}).map(function(x){return x.id;}));}).catch(function(){});
  var da=E('input',{type:'date',id:'imp-rg-da',value:imp_rg.da}),a=E('input',{type:'date',id:'imp-rg-a',value:imp_rg.a});
  c.campi.da=da;c.campi.a=a;
  var esitoF=E('div',{role:'alert'});
  var form=E('form',{class:'b col',role:'search','aria-label':'Filtri del registro',novalidate:'novalidate'},[
    E('div',{class:'campi'},[campoTesto('chi','Chi (sub)','Identificativo dell’utente'),campoTesto('azione','Azione','es. segreto.impostato'),campoTesto('oggetto','Oggetto','Chiave o id'),campo('Attività',bus),campo('Dal',da),campo('Al',a)]),
    esitoF,
    E('div',{class:'row w'},[E('button',{type:'submit',class:'btn pri sm'},[I('cerca','s'),'Applica i filtri']),btn('Azzera',function(){
      ['chi','azione','oggetto','business','da','a'].forEach(function(k){imp_rg[k]='';c.campi[k].value='';});
      esitoF.textContent='';imp_rg_cerca(c);
    },'sm')])
  ]);
  form.addEventListener('submit',function(ev){
    ev.preventDefault();
    esitoF.textContent='';
    if(da.value&&a.value&&da.value>a.value){esitoF.appendChild(E('div',{class:'err'},[I('allarme'),E('span',{text:'La data iniziale è dopo quella finale: correggi l’intervallo.'})]));da.setAttribute('aria-invalid','true');da.focus();return;}
    da.removeAttribute('aria-invalid');
    ['chi','azione','oggetto','business','da','a'].forEach(function(k){imp_rg[k]=c.campi[k].value.trim();});
    imp_rg_cerca(c);
  });
  c.piuBt=E('button',{type:'button',class:'btn sm',text:'Carica altri'});
  c.piuBt.addEventListener('click',function(){imp_rg_altri(c);});
  c.piu=E('div',{hidden:true},E('div',{class:'more'},c.piuBt));
  corpo.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},['Registro attività',E('span',{class:'sp'}),c.n,btn('Esporta CSV',function(){imp_rg_esporta();},'sm','scarica')]),
    form,
    E('div',{class:'fbar'},c.chips),
    c.lista,
    c.piu
  ]));
  return imp_rg_cerca(c);
}
`;

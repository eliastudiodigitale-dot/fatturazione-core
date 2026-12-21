// Impostazioni: navigazione verticale a sinistra (SLA, Risposte rapide, Variabili, Sicurezza, Fatturazione, Proforme, Business, Utenti, Registro attività: solo owner; Personalizza: tutti).
export const IMPOSTAZIONI = String.raw`
function impostazioni(){
  var R=rotta(),sub=R.sub||(puo('impostazioni')?'sla':'personalizza');
  var pg=pagina('Impostazioni',null,'regole che cambiano nel tempo e preferenze personali');
  // Voci con permesso proprio (solo owner, #58 D15): chiave, titolo, icona, permesso, funzione (imp_*, nei file src/ui/imp-*.ts)
  var extra=[
    ['variabili','Variabili','lucchetto','impostazioniVariabili',function(c){return imp_variabili(c);}],
    ['sicurezza','Sicurezza','lucchetto','impostazioniVariabili',function(c){return imp_sicurezza(c);}],
    ['fatturazione','Fatturazione','fatture','impostazioniFatturazione',function(c){return imp_fatturazione(c);}],
    ['proforme','Proforme','fatture','impostazioniFatturazione',function(c){return imp_proforme(c);}],
    ['business','Business','azienda','impostazioniBusiness',function(c){return imp_business(c);}],
    ['utenti','Utenti','utente','utenti',function(c){return imp_utenti(c);}],
    ['registro','Registro attività','documento','audit',function(c){return imp_registro(c);}]
  ].filter(function(x){return puo(x[3]);});
  var voci=(puo('impostazioni')?[['sla','SLA','orologio'],['risposte','Risposte rapide','messaggio']]:[]).concat(extra).concat([['personalizza','Personalizza','schermo']]);
  var nav=E('div',{class:'set-nav'},voci.map(function(v){return E('button',{type:'button',class:sub===v[0]?'on':'','aria-current':sub===v[0]?'page':null,on:{click:function(){vai('impostazioni/'+v[0]);}}},[I(v[2],'s'),v[1]]);}));
  var corpo=E('div',{class:'col'});
  pg.appendChild(E('div',{class:'set'},[nav,corpo]));
  S.tasti=null;
  if(sub==='personalizza'){personalizza(corpo);return Promise.resolve();}
  var nuova=extra.filter(function(x){return x[0]===sub;})[0];
  if(nuova)return nuova[4](corpo);
  if(!puo('impostazioni')||sub==='variabili'||sub==='sicurezza'||sub==='fatturazione'||sub==='proforme'||sub==='business'||sub==='utenti'||sub==='registro'){corpo.appendChild(vuoto('Non disponibile per il tuo ruolo','','lucchetto'));return Promise.resolve();}
  if(sub==='risposte')return risposteRapide(corpo);
  return slaImpostazioni(corpo);
}

// ---------------------------------------------------------------- Personalizza
function personalizza(corpo){
  function scelta(chiave,valore,titolo,descr,classe){
    var anteprima=classe==='comoda'||classe==='compatta'?[E('u'),E('u'),E('u'),E('u')]:[E('i',{class:'l'}),E('i',{class:'r'},[E('u',{class:'k'}),E('u'),E('u',{class:'m'})])];
    return E('button',{type:'button',class:'sc '+classe+(pref(chiave,chiave==='tema'?'auto':'comoda')===valore?' on':''),on:{click:function(){setPref(chiave,valore);applicaTema();avviso('Preferenza salvata');carica();}}},[
      E('div',{class:'an'},anteprima),E('b',{text:titolo}),E('div',{class:'mut',text:descr})]);
  }
  corpo.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'Tema'}),E('div',{class:'b col'},[
    E('div',{class:'mut',text:'Come appare il portale. "Automatico" segue il tema del tuo computer.'}),
    E('div',{class:'scelte'},[scelta('tema','chiaro','Chiaro','Sfondo chiaro','chiaro'),scelta('tema','scuro','Scuro','Sfondo scuro','scuro'),scelta('tema','auto','Automatico','Segue il sistema','auto')])
  ])]));
  corpo.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'Densità'}),E('div',{class:'b col'},[
    E('div',{class:'mut',text:'Quante righe vedi nello stesso spazio.'}),
    E('div',{class:'scelte'},[scelta('densita','comoda','Comoda','Più respiro tra le righe','comoda'),scelta('densita','compatta','Compatta','Più righe a schermo','compatta')])
  ])]));
  corpo.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'Tastiera'}),E('div',{class:'b col'},[
    E('label',{class:'ck'},[E('input',{type:'checkbox',class:'sw',role:'switch',checked:scorciatoieAttive()?true:null,on:{change:function(ev){setPref('scorciatoie',ev.target.checked?'si':'no');avviso(ev.target.checked?'Scorciatoie a un tasto accese':'Scorciatoie a un tasto spente');}}}),'Scorciatoie a un solo tasto (j, k, a, x, c, r, e, f, z, /, ? e i numeri)']),
    E('div',{class:'mut',text:'Se usi la sintesi vocale o il riconoscimento vocale, spegnile per evitare azioni involontarie. Cmd o Ctrl+K e Esc funzionano sempre.'})
  ])]));
  corpo.appendChild(E('div',{class:'mut',text:'Le preferenze valgono per questo browser.'}));
}

// ---------------------------------------------------------------- risposte rapide
function risposteRapide(corpo){
  return api('/risposte-rapide').then(function(d){
    S.risposte=d.risposte;
    var bus=S.opz.business||[];
    function modaleRisposta(x){
      var nome=inp('rr-nome',x?x.nome:'','text',{maxlength:'80'});
      var testo=E('textarea',{id:'rr-testo',maxlength:'4000'},x?x.testo:'');
      var biz=sel('rr-bus',bus.map(function(b){return [b,nomeBiz(b)];}),x&&x.business?x.business:'','Tutte le attività');
      modale(x?'Modifica risposta':'Nuova risposta rapida',E('div',{class:'col'},[campo('Nome (come appare nel menu)',nome),campo('Testo',testo),campo('Vale per',biz),E('div',{class:'mut',text:'Segnaposto: {{cliente}} nome del cliente, {{agente}} il tuo nome, {{rif}} riferimento del ticket.'})]),[{testo:'Annulla'},{testo:'Salva',pri:true,fn:function(){
        var b={nome:val('rr-nome'),testo:$('#rr-testo').value.trim(),business:val('rr-bus')||null};
        if(!b.nome||!b.testo){avviso('Servono nome e testo',true);return;}
        (x?chiama('PATCH','/risposte-rapide/'+x.id,b):chiama('POST','/risposte-rapide',b)).then(function(){chiudiModale();avviso('Salvata');S.risposte=null;carica();}).catch(fallita);
      }}]);
    }
    var lista=E('div',{class:'b'});
    if(!d.risposte.length)lista.appendChild(vuoto('Nessuna risposta rapida','Sono testi pronti da inserire nelle risposte ai ticket: presa in carico, richiesta di informazioni, chiusura.','messaggio'));
    d.risposte.forEach(function(x){lista.appendChild(E('div',{class:'li'},[E('div',{class:'tt'},[E('b',{text:x.nome}),E('span',{text:x.testo.slice(0,140)})]),tag(x.business?nomeBiz(x.business):'Tutte le attività',x.business?'blu':''),btn('Modifica',function(){modaleRisposta(x);},'sm'),btn('Elimina',function(){chiedi('Eliminare la risposta?','"'+x.nome+'" non comparirà più nel menu.','Elimina',function(){chiama('DELETE','/risposte-rapide/'+x.id).then(function(){avviso('Eliminata');S.risposte=null;carica();}).catch(fallita);});},'sm rosso')]));});
    corpo.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},['Risposte rapide',E('span',{class:'sp'}),btn('Nuova risposta',function(){modaleRisposta(null);},'pri sm','piu')]),lista]));
  });
}

// ---------------------------------------------------------------- SLA
function rigaPiano(x){
  var r=E('div',{class:'piano-r','data-piano':'1'},[
    inp('',x.piano,'text',{maxlength:'16','data-n':'1',placeholder:'es. 48h','aria-label':'Nome del piano'}),
    inp('',x.prima_risposta_ore,'number',{min:'1',max:'720','data-pr':'1','aria-label':'Prima risposta (ore)'}),
    inp('',x.risoluzione_ore,'number',{min:'1',max:'2160','data-ri':'1','aria-label':'Risoluzione (ore)'}),
    btn('Togli',function(){var p=r.parentNode;p.removeChild(r);p.dispatchEvent(new Event('piani'));},'sm rosso')
  ]);
  return r;
}
function schedaSla(b,i){
  var p='s'+i+'-';
  var chk=E('input',{type:'checkbox',class:'sw',id:p+'st',checked:Boolean(b.standard),role:'switch'});
  var piani=E('div',{id:p+'piani','data-piani':'1',class:'col'},b.piani.map(rigaPiano));
  var def=E('select',{id:p+'def'});
  function riempi(corrente){
    def.textContent='';
    var nomi=$$('[data-n]',piani).map(function(e){return e.value.trim();}).filter(Boolean);
    [['','SLA standard'],['nessuno','Nessun SLA (best effort)']].concat(nomi.map(function(n){return [n,'Piano '+n];})).forEach(function(o){var op=E('option',{value:o[0],text:o[1]});if(o[0]===corrente)op.setAttribute('selected','');def.appendChild(op);});
  }
  riempi(b.piano_predefinito||'');
  piani.addEventListener('input',function(){riempi(def.value);});piani.addEventListener('piani',function(){riempi(def.value);});
  var prima=inp(p+'pr',b.standard?b.standard.prima_risposta_ore:'','number',{min:'1',max:'720'}),ris=inp(p+'ri',b.standard?b.standard.risoluzione_ore:'','number',{min:'1',max:'2160'});
  var sincro=function(){prima.disabled=!chk.checked;ris.disabled=!chk.checked;};
  chk.addEventListener('change',sincro);sincro();
  return E('div',{class:'card','data-bus':b.business},[E('div',{class:'h'},[av(nomeBiz(b.business),'sq'),nomeBiz(b.business)]),E('div',{class:'b col'},[
    E('label',{class:'ck'},[chk,'Questa attività ha un SLA standard proprio (altrimenti vale il valore di partenza)']),
    E('div',{class:'campi'},[campo('Prima risposta (ore)',prima),campo('Risoluzione (ore)',ris)]),
    E('div',{class:'mut',text:'La priorità accorcia o allunga lo SLA standard (urgente ×0,25, alta ×0,5, bassa ×2). I piani a pagamento hanno termini fissi.'}),
    E('div',{class:'cap',text:'Piani a pagamento'}),E('div',{class:'piano-h mut'},[E('span',{text:'Nome'}),E('span',{text:'Prima risposta (ore)'}),E('span',{text:'Risoluzione (ore)'}),E('span')]),piani,
    E('div',{class:'row'},btn('Aggiungi piano',function(){piani.appendChild(rigaPiano({piano:'',prima_risposta_ore:24,risoluzione_ore:72}));riempi(def.value);},'sm','piu')),
    campo('Piano dei ticket senza piano indicato',def)
  ])]);
}
function leggiSla(){
  var out={predefinito:{prima_risposta_ore:Number(val('s-prima')),risoluzione_ore:Number(val('s-ris'))},business:[]};
  $$('[data-bus]').forEach(function(box,i){
    var p='s'+i+'-',st=spunta(p+'st');
    out.business.push({business:box.getAttribute('data-bus'),standard:st?{prima_risposta_ore:Number(val(p+'pr')),risoluzione_ore:Number(val(p+'ri'))}:null,piano_predefinito:val(p+'def')||null,
      piani:$$('[data-piano]',box).map(function(r){return {piano:$('[data-n]',r).value.trim(),prima_risposta_ore:Number($('[data-pr]',r).value),risoluzione_ore:Number($('[data-ri]',r).value)};}).filter(function(x){return x.piano;})});
  });
  return out;
}
function slaImpostazioni(corpo){
  return api('/impostazioni/sla').then(function(d){
    corpo.appendChild(E('div',{class:'card'},[E('div',{class:'h',text:'SLA: tempi di assistenza per attività'}),E('div',{class:'b col'},[
      E('div',{class:'mut',text:'Ore di calendario dall’apertura del ticket. Le modifiche valgono subito per i ticket nuovi; i ticket già aperti non cambiano (per ricalcolarne uno cambia il suo piano dal ticket). I piani tolti restano nello storico e si possono rimettere.'}),
      E('div',{class:'campi'},[campo('Valore di partenza: prima risposta (ore)',inp('s-prima',d.predefinito.prima_risposta_ore,'number',{min:'1',max:'720'})),campo('Valore di partenza: risoluzione (ore)',inp('s-ris',d.predefinito.risoluzione_ore,'number',{min:'1',max:'2160'}))])
    ])]));
    d.business.forEach(function(b,i){corpo.appendChild(schedaSla(b,i));});
    if(!d.business.length)corpo.appendChild(E('div',{class:'card'},vuoto('Nessuna attività','Compaiono qui le attività configurate nelle fonti ticket e in ClickUp.','azienda')));
    corpo.appendChild(E('div',{class:'row'},btn('Salva tutte le impostazioni SLA',function(){
      chiama('PUT','/impostazioni/sla',leggiSla()).then(function(){avviso('Impostazioni SLA salvate');return api('/piani-sla');}).then(function(p){S.piani=p;carica();}).catch(fallita);
    },'pri','fatto')));
  });
}
`;

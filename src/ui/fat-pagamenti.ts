// Fatturazione, stato pagata (U-F1, #54.6, #58 D11 D15): blocco "Pagamento" nel dettaglio di una fattura (sola lettura) e finestra "Modifica" (#207).
// Convenzioni: prefisso fat_ (o FAT_), nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Le rotte sono in src/api-fatture.ts: GET/POST /documenti/:ref/modifica (permesso fatturePagamenti: owner e amministrazione).
export const FAT_PAGAMENTI = String.raw`
// ---------------------------------------------------------------- Fatturazione: pagamenti
/** Stato di pagamento di una fattura non annullata: [testo, tono del tag]. Per proforme e documenti annullati il server manda null (niente tag). */
var FAT_PAGST={pagata:['Pagato','verde'],da_pagare:['Da incassare','ambra']};
/** Opzioni del filtro "Pagamento": la chiave in S.f è pagamento. */
var FAT_PAGAMENTO_OPZ=[['da_pagare','Da incassare'],['pagata','Pagato']];
/** I vecchi valori "scaduta" e "non pagate" (viste salvate) valgono "da incassare". */
function fat_pagamento(v){return v&&String(v).indexOf('scaduta')>=0&&String(v).indexOf('pagata')<0?'da_pagare':v;}
var FAT_METODO_TESTO={bonifico:'Bonifico',contanti:'Contanti',altro:'Altro',stripe:'Stripe',gocardless:'GoCardless'};
/** Errori del servizio (campo codice) in italiano chiaro, per le finestre dei pagamenti. */
var FAT_ERRORI={
  data_futura:'La data di incasso non può essere futura.',
  data_non_valida:'La data non è valida: scegli un giorno del calendario.'
};
var fat_osserva=null;

// ---- formati
/** Una data AAAA-MM-GG (colonna date del servizio) come GG/MM/AAAA. Niente Date: un giorno del calendario non ha fuso orario e con new Date scivolerebbe di un giorno. */
function fat_giorno(s){
  if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))return '-';
  return s.split('-').reverse().join('/');
}
/** Oggi come AAAA-MM-GG a Roma (come il servizio): è il limite massimo della data di pagamento. */
function fat_oggi(){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}
/** Chi ha registrato un pagamento: mai il sub dell'utente, solo "Stripe", "GoCardless" o "Utente". */
function fat_chi(x){
  var r=String(x||'');
  if(r==='servizio:stripe')return 'Stripe';
  if(r==='servizio:gocardless')return 'GoCardless';
  return 'Utente';
}
function fat_tagPagamento(stato){
  var p=FAT_PAGST[stato];
  return p?tag(p[0],p[1]):null;
}
function fat_nomeDoc(d){return (d.tipo==='fattura'?'Fattura ':d.tipo==='nota_credito'?'Nota di credito ':'Proforma ')+d.numero+'/'+d.anno;}
function fat_errore(e){
  var c=e&&e.dati&&e.dati.codice;
  if(c&&FAT_ERRORI[c])return FAT_ERRORI[c];
  return e&&e.message?e.message:'Operazione non riuscita.';
}

// ---- hash del dettaglio
/** Il dettaglio aperto sta nell'indirizzo (#/fatture/<riferimento>): dopo la riautenticazione si torna al documento. replaceState non fa partire hashchange, quindi la pagina non si ricarica. */
function fat_hash(ref){
  var R=rotta();
  if(R.sez!=='fatture')return;
  var h='#/fatture/'+enc(ref);
  if(location.hash!==h)history.replaceState(null,'',h);
}
/** Alla chiusura del pannello l'indirizzo torna a #/fatture: altrimenti un ricaricamento successivo (un filtro, per esempio) lo riaprirebbe. */
function fat_osservaChiusura(){
  var d=$('#dettaglio');
  if(!d||!window.MutationObserver)return;
  if(fat_osserva)fat_osserva.disconnect();
  fat_osserva=new MutationObserver(function(){
    if(!d.hidden)return;
    fat_osserva.disconnect();fat_osserva=null;
    var R=rotta();
    if(R.sez==='fatture'&&R.sub)history.replaceState(null,'','#/fatture');
  });
  fat_osserva.observe(d,{attributes:true,attributeFilter:['hidden']});
}
/** Dopo una modifica: l'elenco si ricarica e, con il riferimento nell'indirizzo, la pagina riapre da sé il dettaglio aggiornato (carica non chiude il pannello su #/fatture/<ref>). */
function fat_ricarica(ref){
  fat_hash(ref);
  carica();
}

// ---- finestre
/** Bottoni della finestra aperta, spenti mentre la richiesta è in corso (insieme al blocco logico inCorso: niente doppio invio). */
function fat_occupato(on){
  $$('#modale .az2 button').forEach(function(b){b.disabled=on;b.setAttribute('aria-busy',on?'true':'false');});
}
/**
 * Finestra di un'azione su un documento. azioni: [{testo, pri, prepara, errore?}] oltre ad "Annulla" (errore(e) vede 400 e 409 prima del messaggio); prepara() dà {errore, campo} (controllo lato client, nessuna richiesta)
 * oppure {richiesta: funzione che dà la promessa, ok: messaggio}. 400 e 409 si mostrano dentro la finestra (regione alert); 401 con rifai_login, 503 e il resto vanno a fallita.
 */
function fat_modale(titolo,corpo,ref,azioni){
  var esito=E('div',{role:'alert'}),inCorso=false;
  function mostra(msg,campoId){
    esito.textContent='';
    esito.appendChild(E('div',{class:'err'},[I('allarme'),E('span',{text:msg})]));
    var f=campoId?$('#'+campoId):null;
    if(f){f.setAttribute('aria-invalid','true');f.focus();}
  }
  function esegui(a){
    if(inCorso)return;
    esito.textContent='';
    var p=a.prepara();
    if(p.errore){mostra(p.errore,p.campo);return;}
    inCorso=true;fat_occupato(true);
    p.richiesta().then(function(){
      inCorso=false;chiudiModale();avviso(p.ok);fat_ricarica(ref);
    }).catch(function(e){
      inCorso=false;fat_occupato(false);
      if(e&&(e.status===409||e.status===400)){if(a.errore)a.errore(e);mostra(fat_errore(e),null);}
      else if(e&&(e.status===422||e.status===502))mostra(fat_errore(e),null);
      else fallita(e);
    });
  }
  modale(titolo,E('div',{class:'col'},[corpo,esito]),[{testo:'Annulla'}].concat(azioni.map(function(a){return {testo:a.testo,pri:a.pri,fn:function(){esegui(a);}};})));
}
// ---- Modifica (#207): data, totale, stato e data di incasso
/** Si offre per proforme senza fattura e fatture non inviate; il servizio rilegge ClickUp e ha l'ultima parola. */
function fat_modificabile(d){
  if(!puo('fatturePagamenti')||(d.tipo!=='proforma'&&d.tipo!=='fattura')||!d.clickup_task_id)return false;
  if(d.stato==='annullato'||d.stato==='riservato'||d.gruppo==='completo'||d.gruppo==='annullato')return false;
  if(!d.gruppo&&(d.stato==='inviato_sdi'||d.stato==='consegnato'))return false;
  return d.tipo==='fattura'||(!d.fattura_collegata&&!(d.clickup&&d.clickup.fatturata));
}
/** Solo i campi cambiati rispetto a ciò che la finestra mostrava. */
function fat_toccati(prima){
  var n={},dt=val('fat-mod-data'),tot=val('fat-mod-totale'),st=val('fat-mod-stato'),inc=val('fat-mod-incasso')||null;
  if(dt&&dt!==prima.data)n.data=dt;
  if(tot!==''&&Number(tot)!==prima.totale)n.totale=Number(tot);
  if(st!==prima.stato)n.stato=st;
  if(inc!==prima.incasso)n.incasso=inc;
  return n;
}
function fat_finestraModifica(d,prima){
  var url='/documenti/'+enc(d.ref)+'/modifica';
  var testo=function(v){return v===null||v===undefined?'':String(v);};
  var dt=inp('fat-mod-data',testo(prima.data),'date'),tot=inp('fat-mod-totale',testo(prima.totale),'number',{step:'0.01',min:'0.01'});
  var st=sel('fat-mod-stato',[['da_pagare','Da pagare'],['pagato','Pagato']],prima.stato);
  var inc=inp('fat-mod-incasso',testo(prima.incasso),'date',{max:fat_oggi()});
  inc.disabled=prima.stato!=='pagato';
  // "Pagato" propone la data di incasso (quella di prima, altrimenti oggi); "Da pagare" la svuota.
  function statoCambiato(){
    var pagato=val('fat-mod-stato')==='pagato',c=$('#fat-mod-incasso');
    c.disabled=!pagato;
    c.value=pagato?(c.value||prima.incasso||fat_oggi()):'';
  }
  st.addEventListener('change',statoCambiato);
  var corpo=E('div',{class:'campi'},[campo('Data',dt),campo('Totale (euro)',tot),campo('Stato',st),campo('Data di incasso',inc)]);
  fat_modale('Modifica: '+fat_nomeDoc(d),corpo,d.ref,[{testo:'Salva',pri:true,prepara:function(){
    var n=fat_toccati(prima);
    if(!Object.keys(n).length)return {errore:'Nessuna modifica.'};
    if('totale' in n&&!(n.totale>0))return {errore:'Il totale deve essere maggiore di zero.',campo:'fat-mod-totale'};
    return {ok:'Modifica salvata',richiesta:function(){return chiama('POST',url,{prima:prima,nuovi:n});}};
  },errore:function(e){
    // Cambiato in ClickUp nel frattempo: si mostrano i valori nuovi di quei campi e si ripete il salvataggio.
    var x=e&&e.dati;
    if(!x||x.codice!=='valore_cambiato')return;
    prima=x.valori;
    x.campi.forEach(function(k){var c=$('#fat-mod-'+k);if(c)c.value=testo(prima[k]);});
    if(x.campi.indexOf('stato')>=0){var i=$('#fat-mod-incasso');if(i)i.disabled=prima.stato!=='pagato';}
  }}]);
}
/** I valori si leggono da ClickUp al momento di aprire la finestra. */
function fat_modifica(d){
  return api('/documenti/'+enc(d.ref)+'/modifica').then(function(r){fat_finestraModifica(d,r.valori);}).catch(fallita);
}
function fat_modificaBlocco(d){
  if(!fat_modificabile(d))return null;
  return E('div',{class:'row w'},E('button',{type:'button',class:'btn sm','aria-label':'Modifica '+fat_nomeDoc(d),'aria-haspopup':'dialog',on:{click:function(){fat_modifica(d);}},text:'Modifica'}));
}
// ---- blocco nel dettaglio
/** Storico degli incassi registrati (restano anche dopo che lo stato pagata è stato tolto). Registrato da: Stripe, GoCardless o Utente, mai il sub. */
function fat_storico(righe){
  if(!righe||!righe.length)return E('p',{class:'mut',text:'Nessun pagamento registrato.'});
  return E('div',{class:'card sp0'},E('table',{class:'tbl'},[
    E('caption',{class:'sr',text:'Storico dei pagamenti registrati'}),
    E('thead',null,E('tr',null,[E('th',{scope:'col',text:'Data'}),E('th',{scope:'col',text:'Metodo'}),E('th',{scope:'col',text:'Registrato da'}),E('th',{scope:'col',class:'n',text:'Importo'})])),
    E('tbody',null,righe.map(function(x){
      return E('tr',null,[E('td',{class:'nb',text:fat_giorno(x.data)}),E('td',{text:FAT_METODO_TESTO[x.metodo]||'Altro'}),E('td',{text:fat_chi(x.registrato_da)}),E('td',{class:'n num',text:euro2(Number(x.importo))})]);
    }))
  ]));
}
/** Blocco "Pagamento" del dettaglio: solo per le fatture. Le azioni solo con il permesso fatturePagamenti e solo su fatture non annullate. */
function fat_blocco(d){
  if(d.tipo!=='fattura')return null;
  var annullata=d.stato==='annullato';
  var kids=[E('div',{class:'cap',text:'Pagamento'})];
  if(annullata){
    kids.push(E('p',{class:'mut',text:'Documento annullato: nessun pagamento da registrare.'}));
  }else{
    kids.push(kv([
      ['Stato',fat_tagPagamento(d.stato_pagamento)||'-'],
      d.data_pagamento?['Pagata il',fat_giorno(d.data_pagamento)]:null,
      d.data_pagamento?['Metodo',FAT_METODO_TESTO[d.metodo_pagamento]||'-']:null
    ]));
  }
  kids.push(E('div',{class:'cap',text:'Storico dei pagamenti'}));
  kids.push(fat_storico(d.pagamenti));
  return E('div',{class:'col'},kids);
}
`;

// Fatturazione, stato pagata (U-F1, #54.6, #58 D11 D15): blocco "Pagamento" nel dettaglio di una fattura, segna pagata, togli pagata, imposta scadenza.
// Convenzioni: prefisso fat_ (o FAT_), nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Le rotte sono in src/api-fatture.ts: POST/DELETE /documenti/:ref/pagamento e PATCH /documenti/:ref/scadenza (permesso fatturePagamenti: owner e amministrazione).
export const FAT_PAGAMENTI = String.raw`
// ---------------------------------------------------------------- Fatturazione: pagamenti
/** Stato di pagamento di una fattura non annullata: [testo, tono del tag]. Per proforme e documenti annullati il server manda null (niente tag). */
var FAT_PAGST={pagata:['Pagata','verde'],scaduta:['Scaduta','rosso'],da_pagare:['Da incassare','ambra']};
/** Opzioni del filtro "Pagamento": la chiave in S.f è pagamento; "Non pagate" è da_pagare,scaduta (lo imposta anche la home). */
var FAT_PAGAMENTO_OPZ=[['da_pagare','Da incassare'],['scaduta','Scadute'],['pagata','Pagate'],['da_pagare,scaduta','Non pagate']];
var FAT_METODI=[['bonifico','Bonifico'],['contanti','Contanti'],['altro','Altro']];
var FAT_METODO_TESTO={bonifico:'Bonifico',contanti:'Contanti',altro:'Altro',stripe:'Stripe',gocardless:'GoCardless'};
/** Errori del servizio (campo codice) in italiano chiaro, per le finestre dei pagamenti. */
var FAT_ERRORI={
  gia_pagata:'Questa fattura risulta già pagata. Chiudi la finestra: il documento si aggiorna alla riapertura.',
  non_pagata:'Questa fattura non risulta pagata, quindi non c’è nulla da togliere.',
  data_futura:'La data del pagamento non può essere futura.',
  data_non_valida:'La data non è valida: scegli un giorno del calendario.',
  importo_diverso_dal_totale:'L’importo non coincide con il totale del documento: il pagamento copre sempre tutta la fattura.',
  documento_annullato:'Il documento è annullato: non si possono registrare pagamenti.',
  non_fattura:'Si possono segnare come pagate solo le fatture, non le proforme.'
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
 * Finestra di un'azione sui pagamenti. azioni: [{testo, pri, prepara}] oltre ad "Annulla"; prepara() dà {errore, campo} (controllo lato client, nessuna richiesta)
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
      if(e&&(e.status===409||e.status===400))mostra(fat_errore(e),null);
      else fallita(e);
    });
  }
  modale(titolo,E('div',{class:'col'},[corpo,esito]),[{testo:'Annulla'}].concat(azioni.map(function(a){return {testo:a.testo,pri:a.pri,fn:function(){esegui(a);}};})));
}
/** Segna pagata: data (oggi, mai futura) e metodo; l'importo è il totale del documento e si mostra soltanto (non si invia: il servizio usa il totale). */
function fat_segnaPagata(d){
  var oggi=fat_oggi(),url='/documenti/'+enc(d.ref)+'/pagamento';
  var dt=inp('fat-pag-data',oggi,'date',{max:oggi,required:'required'});
  var corpo=E('div',{class:'campi'},[
    E('p',{text:'La fattura risulterà pagata per tutto il suo importo. Non ci sono pagamenti parziali.'}),
    campo('Data del pagamento',dt),
    campo('Metodo',sel('fat-pag-metodo',FAT_METODI,'bonifico')),
    E('div',null,[E('div',{class:'cap',text:'Importo'}),E('b',{class:'num',text:euro2(Number(d.totale))}),E('span',{class:'mut',text:' (totale del documento)'})])
  ]);
  fat_modale('Segna come pagata: '+fat_nomeDoc(d),corpo,d.ref,[{testo:'Segna pagata',pri:true,prepara:function(){
    var v=val('fat-pag-data');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return {errore:'Scegli la data del pagamento.',campo:'fat-pag-data'};
    if(v>fat_oggi())return {errore:FAT_ERRORI.data_futura,campo:'fat-pag-data'};
    return {ok:'Fattura segnata come pagata',richiesta:function(){return chiama('POST',url,{data:v,metodo:val('fat-pag-metodo')});}};
  }}]);
}
/** Togli pagata: conferma esplicita prima della DELETE. Può chiedere di confermare di nuovo l'accesso (401 rifai_login, passa a fallita). */
function fat_togliPagata(d){
  var corpo=E('div',{class:'col'},[
    E('p',{text:fat_nomeDoc(d)+' tornerà da incassare. Lo storico dei pagamenti resta visibile nel documento e l’operazione resta nel registro delle attività. La scadenza non cambia.'}),
    d.data_pagamento?E('p',{class:'mut',text:'Pagata il '+fat_giorno(d.data_pagamento)+(d.metodo_pagamento?' ('+(FAT_METODO_TESTO[d.metodo_pagamento]||'altro metodo')+')':'')+'.'}):null
  ]);
  fat_modale('Togliere lo stato pagata?',corpo,d.ref,[{testo:'Togli lo stato pagata',pri:true,prepara:function(){
    return {ok:'Stato pagata tolto',richiesta:function(){return chiama('DELETE','/documenti/'+enc(d.ref)+'/pagamento');}};
  }}]);
}
/** Imposta scadenza: una data, oppure "Rimuovi scadenza" (null). */
function fat_impostaScadenza(d){
  var url='/documenti/'+enc(d.ref)+'/scadenza';
  var corpo=E('div',{class:'campi'},[
    E('p',{text:'Senza scadenza una fattura non risulta mai scaduta.'}),
    campo('Scadenza',inp('fat-scad-data',d.scadenza||'','date'))
  ]);
  var azioni=[];
  if(d.scadenza)azioni.push({testo:'Rimuovi scadenza',prepara:function(){return {ok:'Scadenza rimossa',richiesta:function(){return chiama('PATCH',url,{scadenza:null});}};}});
  azioni.push({testo:'Salva scadenza',pri:true,prepara:function(){
    var v=val('fat-scad-data');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(v))return {errore:'Scegli la data di scadenza, oppure usa “Rimuovi scadenza”.',campo:'fat-scad-data'};
    return {ok:'Scadenza salvata',richiesta:function(){return chiama('PATCH',url,{scadenza:v});}};
  }});
  fat_modale('Scadenza di '+fat_nomeDoc(d),corpo,d.ref,azioni);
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
      d.data_pagamento?['Metodo',FAT_METODO_TESTO[d.metodo_pagamento]||'-']:null,
      ['Scadenza',fat_giorno(d.scadenza)]
    ]));
    if(puo('fatturePagamenti')){
      var az=[];
      if(!d.data_pagamento)az.push(btn('Segna pagata',function(){fat_segnaPagata(d);},'pri sm','fatto'));
      else az.push(btn('Togli pagata',function(){fat_togliPagata(d);},'sm rosso'));
      az.push(btn('Imposta scadenza',function(){fat_impostaScadenza(d);},'sm','calendario'));
      kids.push(E('div',{class:'row w'},az));
    }
  }
  kids.push(E('div',{class:'cap',text:'Storico dei pagamenti'}));
  kids.push(fat_storico(d.pagamenti));
  return E('div',{class:'col'},kids);
}
`;

// Nota di credito (#9, #24, #115, #124, #132): pulsante "Emetti nota di credito" nel dettaglio di una fattura inviata allo SDI (solo owner, OTP recente) e promemoria
// nel dettaglio della nota. La rotta è in src/api-nota-credito.ts: POST /documenti/:ref/nota-credito {motivo, nota?}. Il servizio non genera nessun PDF: dice il numero
// (NN/anno) e Elia emette la nota sulla piattaforma del commercialista con lo stesso numero.
// Convenzioni: prefisso nc_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md). Gli elenchi dei motivi
// (ANN_MOTIVI, ANN_NOTA_MAX) sono quelli dell'annullo della proforma, definiti in src/ui/fattura-sdi.ts: un solo elenco, lo stesso del servizio (MOTIVI_NOTA).
// Accessibilità (docs/accessibilita.md): finestra del portale (titolo, fuoco, Esc, trappola del Tab), importo in un campo di sola lettura con etichetta, conferma con
// una casella, pulsante spento finché non è spuntata e durante la richiesta, errori in una regione alert, avanzamento e risultato in una regione status con il fuoco.
// Nessun dato del cliente nella pagina: solo numeri, importo e codici.
export const NOTA_CREDITO = String.raw`
// ---------------------------------------------------------------- Nota di credito
/** Messaggi più chiari di quelli del server per gli errori che l'operatore può risolvere da solo; gli altri mostrano il messaggio del servizio, già in italiano. */
var NC_ERRORI={
  otp_richiesto:'Conferma di nuovo l’accesso con il codice OTP e riprova.',
  servizio_bloccato:'Il servizio è in modalità bloccata: nessuna emissione. Controlla gli avvisi.'
};
function nc_errore(e){
  var c=e&&e.dati&&e.dati.codice;
  if(c&&NC_ERRORI[c])return NC_ERRORI[c];
  if(c==='migrazione_010_mancante')return 'La migrazione 010 non è ancora applicata: le note di credito non si possono emettere. Nessun numero consumato.';
  return sdi_errore(e);
}
/** La fattura può avere una nota: inviata allo SDI o consegnata (la fattura non si annulla mai, #9). */
function nc_possibile(d){return d.tipo==='fattura'&&(d.stato==='inviato_sdi'||d.stato==='consegnato');}
/**
 * Finestra "Emetti nota di credito": importo uguale al totale della fattura (solo da leggere, la nota è sempre totale), motivo da elenco, nota facoltativa di 200 caratteri
 * (niente nomi né dati dei clienti), avviso e conferma con una casella. Dopo il successo la finestra mostra il numero da usare sulla piattaforma del commercialista.
 * Con ripresa (nota con il numero già riservato, ClickUp non rispondeva) la stessa richiesta riprende dallo stesso numero. Se l'OTP è scaduto si apre il riquadro sopra la finestra e la richiesta riparte (chiama, #188).
 */
function nc_emetti(d,ripresa){
  var corso=false,num=d.numero+'/'+d.anno;
  var importo=inp('nc-importo',euro2(Number(d.totale)),'text',{readonly:'readonly','aria-describedby':'nc-h'});
  var mt=E('select',{id:'nc-motivo','aria-describedby':'nc-h nc-er'});
  ANN_MOTIVI.forEach(function(m){mt.appendChild(E('option',{value:m[0],text:m[1]}));});
  var nota=inp('nc-nota','','text',{maxlength:String(ANN_NOTA_MAX),'aria-describedby':'nc-nota-h nc-er'});
  var conf=E('input',{type:'checkbox',id:'nc-conferma','aria-describedby':'nc-er'});
  var st=E('p',{class:'pf-st mut',id:'nc-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'nc-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',text:'Annulla',on:{click:function(){if(!corso)chiudiModale();}}});
  var ok=E('button',{type:'button',class:'btn pri',text:ripresa?'Riprendi la nota di credito':'Emetti nota di credito',disabled:'disabled'});
  var corpo=E('div',{class:'col'});
  conf.addEventListener('change',function(){ok.disabled=corso||!conf.checked;});
  function risultato(r){
    corpo.textContent='';
    var righe=[E('p',{id:'nc-ris',class:'pf-st',role:'status','aria-live':'polite',tabindex:'-1',text:'Nota di credito '+r.numero+' emessa sulla fattura '+r.fattura+'.'}),
      E('p',{text:'Ora emettila sulla piattaforma del commercialista con il numero '+r.numero+'. Il servizio non genera nessun PDF: serve lo stesso numero, così le due numerazioni restano uguali.'})];
    (r.avvisi||[]).forEach(function(a){righe.push(E('p',{class:'mut',text:a}));});
    var chiudi=E('button',{type:'button',class:'btn pri',text:'Chiudi',on:{click:function(){chiudiModale();}}});
    var apri=E('button',{type:'button',class:'btn',text:'Apri la nota',on:{click:function(){chiudiModale();dettaglioDocumento(r.ref);}}});
    righe.push(E('div',{class:'row w'},[apri,chiudi]));
    righe.forEach(function(x){corpo.appendChild(x);});
    var s=$('#nc-ris');if(s)s.focus();
  }
  ok.addEventListener('click',function(){
    if(corso||!conf.checked)return;
    er.textContent='';
    corso=true;ok.disabled=true;no.disabled=true;conf.disabled=true;st.textContent='Emissione in corso… può richiedere qualche secondo.';st.focus();
    var body={motivo:mt.value};
    if(nota.value.trim())body.nota=nota.value.trim();
    chiama('POST','/documenti/'+enc(d.ref)+'/nota-credito',body).then(function(r){
      corso=false;
      fat_ricarica(d.ref);
      risultato(r);
    },function(e){
      corso=false;no.disabled=false;conf.disabled=false;ok.disabled=!conf.checked;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;} // OTP scaduto (#112)
      var viva=$('#modale');
      if(viva&&viva.hidden){avviso(nc_errore(e),true);return;}
      if(e&&e.dati&&e.dati.codice==='nota_gia_emessa'){
        // Un clic precedente era già arrivato in fondo: il numero c'è, si mostra e basta.
        ok.hidden=true;conf.disabled=true;er.textContent=nc_errore(e);fat_ricarica(d.ref);no.textContent='Chiudi';no.focus();
        return;
      }
      if(e&&e.dati&&e.dati.numero_riservato)ok.textContent='Riprendi la nota di credito';
      er.textContent=nc_errore(e);
      ok.focus();
    });
  });
  corpo.appendChild(E('p',{id:'nc-h',text:ripresa
    ?'Per la fattura '+num+' il numero della nota è già riservato ma ClickUp non era stato completato. Riprendi: si continua con lo stesso numero, senza consumarne altri.'
    :'La nota di credito storna TUTTA la fattura '+num+': l’importo è uguale al suo totale e non si cambia. Una fattura ha una sola nota di credito e il numero non torna più libero. Il servizio non genera nessun PDF: dopo la conferma ti dice il numero e la nota la emetti tu sulla piattaforma del commercialista con quello stesso numero. Non storna gli incassi di Stripe e GoCardless.'}));
  [campo('Importo (uguale al totale della fattura, prima del bollo)',importo),campo('Motivo',mt),campo('Nota (facoltativa, al massimo '+ANN_NOTA_MAX+' caratteri)',nota),
    E('p',{class:'mut',id:'nc-nota-h',text:'Niente nomi né dati dei clienti: la nota resta solo nella task della nota di credito in ClickUp.'}),
    E('p',{text:'Controlla in ClickUp che non ci sia già una nota per questa fattura.'}),
    E('label',{class:'f'},[conf,' Ho capito: la nota storna tutta la fattura '+num]),st,er,E('div',{class:'row w'},[no,ok])].forEach(function(x){corpo.appendChild(x);});
  modale((ripresa?'Riprendi la nota di credito: ':'Emetti nota di credito: ')+fat_nomeDoc(d),corpo,[]);
  mt.focus();
}
/**
 * Blocco "Nota di credito" del dettaglio di una fattura inviata allo SDI o consegnata (solo owner, come l'annullo): il pulsante, oppure, se la nota c'è già, il suo numero
 * (con "Riprendi" se il numero è riservato ma ClickUp non è stato completato). Niente blocco per le proforme, le fatture non ancora inviate o senza permesso.
 */
function nc_blocco(d){
  if(!puo('proforme'))return null;
  if(d.tipo==='nota_credito'){
    var n=d.numero+'/'+d.anno;
    return E('div',{class:'col'},[E('div',{class:'cap',text:'Nota di credito'}),
      E('p',{class:'mut',text:'Emettila sulla piattaforma del commercialista con il numero '+n+': il servizio non genera nessun PDF e la numerazione deve restare uguale.'})]);
  }
  if(!nc_possibile(d))return null;
  var nc=d.nota_credito_collegata;
  if(nc&&nc.stato!=='riservato'){
    return E('div',{class:'col'},[E('div',{class:'cap',text:'Nota di credito'}),
      E('p',{class:'mut'},[T('Questa fattura ha già la nota di credito '),E('a',{href:'#/fatture/'+enc(nc.ref),text:nc.numero+'/'+nc.anno,on:{click:function(ev){ev.preventDefault();dettaglioDocumento(nc.ref);}}}),T(': emettila sulla piattaforma del commercialista con lo stesso numero.')])]);
  }
  var ripresa=Boolean(nc);
  return E('div',{class:'col'},[E('div',{class:'cap',text:'Nota di credito'}),
    E('p',{class:'mut',text:ripresa?'Il numero della nota è già riservato ma il passo non è finito (di solito ClickUp non rispondeva). Riprendi: si continua con lo stesso numero.':'Nota di credito totale, una per fattura: il numero non si toglie. La emetti tu sulla piattaforma del commercialista.'}),
    E('div',{class:'row w'},E('button',{type:'button',class:'btn sm','aria-label':(ripresa?'Riprendi la nota di credito della fattura ':'Emetti nota di credito sulla fattura ')+d.numero+'/'+d.anno,'aria-haspopup':'dialog',on:{click:function(){nc_emetti(d,ripresa);}},text:ripresa?'Riprendi la nota di credito':'Emetti nota di credito'}))]);
}
`;

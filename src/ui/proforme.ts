// Proforme da approvare (flusso proforme P1 e P2, #103, #105, solo owner): voce di menu con il numero in attesa, pagina #/proforme con la tabella dei progetti
// che hanno la casella "proforma" vera in ClickUp (B#, progetto, cliente, totale, attività, problemi). Anteprima (P2): apre una finestra con il documento
// generato dal servizio in un iframe con sandbox vuoto (nessuno script, nessun accesso alla pagina del portale). P3 (#110): Approva (conferma, poi il numero
// assegnato e il riquadro delle note facoltative con "Invia email") e Rifiuta (conferma, nessun numero consumato). P4 (#106, #109): sotto la tabella la sezione
// "Approvate da inviare" (proforme con numero reale la cui task non è ancora "pf inviata") e "Invia email": scrive le note, invia con Brevo e porta la task a
// "pf inviata"; un secondo clic non rimanda l'email.
// "Bozze da creare": sotto la tabella delle da approvare, i progetti con lo stato ClickUp "da creare pf" (anche se di tipo done) con i dati per il controllo e il
// pulsante "Crea proforma" (conferma, poi casella proforma vera e proforma subito tra le da approvare; nessun numero consumato). Spento l'interruttore del flusso
// il pulsante è disattivato e la pagina dice perché (n8n è ancora acceso).
// I dati si leggono da ClickUp a ogni apertura e non si salvano in nessun posto del browser (#65): le note restano solo nel riquadro finché non si salvano
// nel servizio (RAM cifrata) e si perdono se si chiude la finestra senza salvarle.
// Convenzioni: prefisso pf_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità (docs/accessibilita.md): tabella con caption e th scope, i problemi sono scritti a parole (mai solo un colore), i pulsanti disattivati
// spiegano il perché con aria-describedby, la tabella scorre in orizzontale su schermi stretti in una regione raggiungibile da tastiera. La finestra
// dell'anteprima è quella del portale (modale: titolo, fuoco sul pulsante Chiudi, Tab che non esce, Esc chiude, il fuoco torna al pulsante Anteprima); l'iframe ha
// un titolo e tabindex 0 per scorrerlo con le frecce (Tab lo lascia).
export const PROFORME = String.raw`
// ---------------------------------------------------------------- Proforme da approvare
var PF_CAMPI={pubTrackId:'pubTrackId',proforma:'proforma',pfCreata:'pf-creata',cliente:'cliente',firmatoPer:'Firmato per'};
var PF_PROBLEMI={email_mancante:'Email mancante',totale_zero:'Totale zero',business_non_riconosciuto:'Business non riconosciuto'};
var PF_PROBLEMI_BOZZA={email_mancante:'Email mancante',totale_zero:'Totale zero',business_non_riconosciuto:'Business non riconosciuto',cliente_mancante:'Cliente non collegato',pubtrackid_mancante:'pubTrackId mancante'};
var PF_STATO_BOZZA={gia_richiesta:'Già tra le proforme da approvare',gia_creata:'Proforma già creata'};
var PF_NOTA='Approva assegna il numero vero, crea il PDF e la task in "proforme e fatture". Rifiuta toglie la casella senza consumare nessun numero.';
var PF_NOTE_MAX=2000;
function pf_campi(l){return (l||[]).map(function(k){return PF_CAMPI[k]||k;}).join(', ');}
/** Testo accessibile del numero in attesa. */
function pf_etichetta(n){return n===1?'1 proforma da approvare':n+' proforme da approvare';}
/** Conteggio per il badge della voce di menu: un errore non rompe nulla (il numero resta quello di prima). Annuncia solo quando il numero sale. */
function pf_conteggio(opz){
  if(!puo('proforme'))return Promise.resolve();
  return api('/proforme/da-approvare/conteggio',null,opz).then(function(c){
    var prima=S.badge.proforme;
    var n=c&&c.attivo&&c.configurato?(c.da_approvare||0):0;
    S.badge.proforme=n;
    if(prima!==undefined&&n>prima)annuncia('Nuove proforme da approvare. In attesa: '+n,false);
  }).catch(function(e){if(e&&e.status===401&&S.oggiVivo)segnaScaduta(e);});
}
function pf_errore(el,e,riprova){
  el.textContent='';
  var testo=e&&e.status===502?'ClickUp non risponde: riprova tra poco.':(e&&e.message?e.message:String(e));
  el.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare le proforme. '}),testo]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
/** Avvisi sulle liste dei progetti: campi attesi mancanti, ambigui o di tipo inatteso, lista rifiutata da ClickUp. Solo nomi di campo, mai dati. */
function pf_avvisi_liste(d){
  var out=[];
  (d.liste||[]).forEach(function(l){
    var nome='Lista '+l.lista;
    if(l.stato==='campi_non_affidabili'){
      var parti=[];
      if(l.campi_mancanti.length)parti.push('mancano i campi '+pf_campi(l.campi_mancanti));
      if(l.campi_ambigui.length)parti.push('ci sono più campi con lo stesso nome: '+pf_campi(l.campi_ambigui));
      if(l.campi_incerti.length)parti.push('il tipo non è quello atteso: '+pf_campi(l.campi_incerti));
      out.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:nome+' non si legge. '}),parti.join('; ')+'. Per prudenza nessun progetto di questa lista viene mostrato.'])]));
    }else if(l.stato==='rifiutata'){
      out.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:nome+' rifiutata da ClickUp. '}),'Controlla l’id della lista in Impostazioni > Variabili (PROFORME_LISTE).'])]));
    }
  });
  return out;
}
/** Anteprima: il documento è una pagina del servizio (GET, solo owner) mostrata in un iframe senza permessi: i dati del cliente restano nel documento, mai nella pagina del portale. */
function pf_anteprima(p){
  // L'iframe non sa gestire un 401 (#112): se per l'orologio della pagina l'OTP e' scaduto (S.otpFino, calcolato da /me), prima si chiede di inserirlo. Nessuna richiesta in piu'.
  if(typeof S.otpFino==='number'&&Date.now()>=S.otpFino){riautentica({otp_richiesto:true,rifai_login:true,url_login:'/dashboard/login?riautentica=1'});return;}
  pf_anteprima_apri(p);
}
function pf_anteprima_apri(p){
  var url='/dashboard/api/proforme/'+enc(p.task_id)+'/anteprima';
  var stato=E('p',{class:'mut',role:'status',text:'Caricamento dell’anteprima…'});
  var fr=E('iframe',{class:'pf-fr',src:url,sandbox:true,title:'Anteprima della proforma '+p.numero,tabindex:'0',referrerpolicy:'no-referrer'});
  fr.addEventListener('load',function(){stato.textContent='Caricamento terminato: nel riquadro c’è l’anteprima, oppure il motivo per cui non è disponibile.';});
  modale('Anteprima proforma '+p.numero,E('div',{class:'col'},[E('p',{class:'mut',text:'Questo è il documento come sarà il PDF. Il numero è solo un segnaposto: il numero vero si assegna all’approvazione.'}),stato,fr]),[{testo:'Chiudi'}]);
  var dlg=$('#modale .sc2');
  if(dlg)dlg.classList.add('pf-ant');
}
/** Messaggio per chi legge: i codici di guasto dello strato ClickUp diventano frasi; le altre risposte del servizio sono già frasi complete (mai dati del cliente). */
function pf_msg(e){
  var m=e&&e.message?e.message:'';
  if(m==='clickup_non_disponibile')return 'ClickUp non risponde: riprova tra poco.';
  if(m==='clickup_coda_piena')return 'ClickUp è occupato: riprova tra qualche secondo.';
  return m||'Operazione non riuscita.';
}
/** Finestra di conferma con avanzamento: il pulsante principale parte una volta sola, durante l'attesa i pulsanti sono spenti e il fuoco resta sul riquadro di stato. */
function pf_conferma(titolo,testo,okTesto,vai,dopo){
  var corso=false;
  var st=E('p',{class:'pf-st mut',id:'pf-st',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'pf-er',role:'alert'});
  var no=E('button',{type:'button',class:'btn',on:{click:function(){if(!corso)chiudiModale();}},text:'Annulla'});
  var ok=E('button',{type:'button',class:'btn pri',text:okTesto});
  ok.addEventListener('click',function(){
    if(corso)return;
    corso=true;ok.disabled=true;no.disabled=true;er.textContent='';
    st.textContent='Operazione in corso… può richiedere qualche secondo.';st.focus();
    vai().then(function(r){corso=false;st.textContent='';dopo(r);},function(e){
      corso=false;ok.disabled=false;no.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){chiudiModale();fallita(e);return;}
      var chiusa=$('#modale');
      if(chiusa&&chiusa.hidden){avviso(pf_msg(e),true);if(e&&e.status===409)carica();return;} // finestra chiusa con Esc durante l'attesa: l'errore si dice con un avviso, mai in silenzio
      er.textContent=pf_msg(e);
      if(e&&e.dati&&e.dati.numero_riservato)ok.textContent='Riprova';
      if(e&&e.status===409)carica(); // il progetto non è più com'era: l'elenco si aggiorna dietro la finestra
      ok.focus();
    });
  });
  modale(titolo,E('div',{class:'col'},[E('p',{text:testo}),st,er,E('div',{class:'row w'},[no,ok])]),[]);
  no.focus(); // modale() senza azioni non sa dove mettere il fuoco: parte dal pulsante meno rischioso
}
/**
 * Finestra delle note e dell'invio, dopo Approva o dalla sezione "Approvate da inviare": le note sono facoltative, vanno solo nel corpo dell'email (mai nel PDF) e
 * restano nella memoria del servizio finché l'email non parte. "Invia email" manda la proforma (PDF in allegato) all'email di lavoro della scheda cliente e porta
 * la task a "pf inviata". Un solo invio alla volta: durante l'attesa i pulsanti sono spenti; se l'email è partita e lo stato non si aggiorna il pulsante riprova
 * solo lo stato (il servizio non rimanda l'email).
 */
function pf_invio(taskId,numero,intro,o){
  var st=E('p',{class:'pf-st mut',id:'pf-nst',role:'status','aria-live':'polite',tabindex:'-1'});
  var er=E('p',{class:'pf-er',id:'pf-ner',role:'alert'});
  var area=E('textarea',{id:'pf-note',rows:'6',maxlength:String(PF_NOTE_MAX),'aria-describedby':'pf-note-h pf-nst pf-ner'});
  var corso=false;
  var salva=E('button',{type:'button',class:'btn',text:'Salva note'});
  var invia=E('button',{type:'button',class:'btn pri',text:'Invia email'});
  var chiudi=E('button',{type:'button',class:'btn',on:{click:function(){if(!corso)chiudiModale();}},text:'Chiudi'});
  function blocca(si){corso=si;salva.disabled=si;invia.disabled=si;chiudi.disabled=si;}
  if(!o.emailOk){invia.disabled=true;invia.setAttribute('aria-describedby','pf-email-h');}
  salva.addEventListener('click',function(){
    if(corso)return;
    blocca(true);er.textContent='';st.textContent='Salvataggio…';
    chiama('POST','/proforme/'+enc(taskId)+'/note',{testo:area.value}).then(function(){blocca(false);if(!o.emailOk)invia.disabled=true;st.textContent=area.value.trim()?'Note salvate.':'Nessuna nota.';},function(e){
      blocca(false);if(!o.emailOk)invia.disabled=true;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      er.textContent=pf_msg(e);
    });
  });
  invia.addEventListener('click',function(){
    if(corso)return;
    blocca(true);er.textContent='';st.textContent='Invio dell’email in corso… può richiedere qualche secondo.';st.focus();
    chiama('POST','/proforme/'+enc(taskId)+'/invia',area.value.trim()?{note:area.value}:{}).then(function(r){
      blocca(false);st.textContent='';
      chiudiModale();
      avviso(r.gia_inviata?'La proforma '+r.numero+' risultava già inviata: nessuna email nuova.':(r.solo_stato?'Stato della proforma '+r.numero+' aggiornato a "pf inviata" (l’email era già partita).':'Email inviata: la proforma '+r.numero+' è ora "pf inviata".'));
      carica();
    },function(e){
      blocca(false);st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){chiudiModale();fallita(e);return;}
      var chiusa=$('#modale');
      if(chiusa&&chiusa.hidden){avviso(pf_msg(e),true);carica();return;} // finestra chiusa con Esc durante l'invio: l'errore si dice con un avviso, mai in silenzio, e l'elenco si aggiorna
      er.textContent=pf_msg(e);
      if(e&&e.dati&&e.dati.email_inviata)invia.textContent='Aggiorna lo stato';
      if(e&&e.status===409)carica();
      invia.focus();
    });
  });
  var corpo=E('div',{class:'col'},[
    E('p',{text:intro}),
    campo('Note per il cliente (facoltative)',area,'l'),
    E('p',{class:'mut',id:'pf-note-h',text:'Le note vanno solo nel corpo dell’email, non nel PDF.'+(o.noteSalvate?' Ci sono già note salvate: se lasci il campo vuoto restano quelle.':'')+' Restano nella memoria del servizio finché l’email non parte: se chiudi questa finestra senza salvarle si perdono.'}),
    st,er,
    E('div',{class:'row w'},[salva,invia,E('span',{class:'sp'}),chiudi]),
    E('p',{class:'mut',id:'pf-email-h',text:o.emailOk?'L’email parte verso l’email di lavoro della scheda cliente, con il PDF in allegato e l’amministrazione in copia nascosta. Se la task è già "pf inviata" non viene rimandata.':'Le email non sono configurate: servono BREVO_API_KEY ed EMAIL_MITTENTE in Impostazioni > Variabili.'})
  ]);
  modale(o.titolo||'Invia la proforma '+numero,corpo,[]);
  area.focus();
}
/** Dopo Approva: il numero assegnato e subito le note e l'invio. */
function pf_approvata(p,r){
  pf_invio(p.task_id,r.numero,(r.gia_completa?'Questa proforma era già stata approvata. ':'Proforma approvata. ')+'Numero assegnato: '+r.numero+'. Il PDF è pronto e la task è nella lista "proforme e fatture". Puoi inviarla subito oppure farlo più tardi dalla sezione "Approvate da inviare".',{emailOk:S.pfEmailOk!==false,noteSalvate:false,titolo:'Proforma '+r.numero+' approvata'});
}
function pf_approva(p){
  pf_conferma('Approva la proforma '+p.numero,'Il servizio assegna il numero vero, genera il PDF e crea la task in "proforme e fatture". Dopo questo passo il numero non si può più togliere dal portale. Totale: '+euro2(p.totale)+'.','Approva',
    function(){return chiama('POST','/proforme/'+enc(p.task_id)+'/approva',{});},
    function(r){pf_approvata(p,r);carica();});
}
function pf_rifiuta(p){
  pf_conferma('Rifiuta la proforma '+p.numero,'La casella proforma del progetto viene tolta in ClickUp. Non si consuma nessun numero e non si crea nessun documento.','Rifiuta',
    function(){return chiama('POST','/proforme/'+enc(p.task_id)+'/rifiuta',{});},
    function(){chiudiModale();avviso('Proforma rifiutata: nessun numero consumato.');carica();});
}
function pf_riga(p){
  var etichette=(p.problemi||[]).map(function(k){return PF_PROBLEMI[k]||k;});
  var az=E('div',{class:'row w'},[
    E('button',{type:'button',class:'btn sm','aria-label':'Anteprima proforma '+p.numero,'aria-haspopup':'dialog',on:{click:function(){pf_anteprima(p);}},text:'Anteprima'})
  ].concat([['Approva',pf_approva],['Rifiuta',pf_rifiuta]].map(function(a){
    return E('button',{type:'button',class:'btn sm','aria-label':a[0]+' proforma '+p.numero,'aria-haspopup':'dialog','aria-describedby':'pf-nota',on:{click:function(){a[1](p);}},text:a[0]});
  })));
  return E('tr',{'data-id':p.task_id},[
    E('td',{class:'nb'},E('b',{text:p.numero})),
    E('td',{text:p.progetto}),
    E('td',null,p.cliente?T(p.cliente):E('span',{class:'mut',text:'non letto da ClickUp'})),
    E('td',{class:'n num',text:euro2(p.totale)}),
    E('td',null,[puntoBiz(p.attivita),p.attivita_nome||nomeBiz(p.attivita)]),
    E('td',null,etichette.length?E('div',{class:'row w'},etichette.map(function(t){return tag(t,'ambra');})):E('span',{class:'mut',text:'Nessuno'})),
    E('td',null,az)
  ]);
}
/** Sezione "Approvate da inviare": proforme con il numero già assegnato la cui email non è ancora partita (task non "pf inviata"). */
function pf_riga_inviare(x,emailOk){
  var az=E('button',{type:'button',class:'btn sm pri','aria-label':'Invia email della proforma '+x.numero,'aria-haspopup':'dialog',on:{click:function(){
    pf_invio(x.task_id,x.numero,'Proforma '+x.numero+' già approvata, da inviare al cliente. Totale: '+euro2(x.totale)+'.',{emailOk:emailOk,noteSalvate:x.note_salvate});
  }},text:'Invia email'});
  return E('tr',{'data-id':x.task_id},[
    E('td',{class:'nb'},E('b',{text:x.numero})),
    E('td',{text:x.documento}),
    E('td',null,x.cliente?T(x.cliente):E('span',{class:'mut',text:'vedi ClickUp'})),
    E('td',{class:'n num',text:euro2(x.totale)}),
    E('td',null,[puntoBiz(x.attivita),x.attivita_nome||nomeBiz(x.attivita)]),
    E('td',{text:giorno(x.data)}),
    E('td',null,az)
  ]);
}
function pf_disegna_inviare(pg,d){
  S.pfEmailOk=d.email_configurata;
  if(!d.attivo||!d.configurato)return;
  var titolo=E('h2',{class:'pf-h2',text:'Approvate da inviare'});
  if(!d.documenti.length){
    pg.appendChild(E('div',{class:'card sp0'},[E('div',{class:'h'},[titolo]),E('p',{class:'mut pf-nota',text:'Nessuna proforma approvata aspetta l’email.'})]));
    return;
  }
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Proforme approvate da inviare'}),
    E('thead',null,E('tr',null,['N.','Documento','Cliente'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Totale'})]).concat(['Attività','Data','Azioni'].map(function(h){return E('th',{scope:'col',text:h});})))),
    E('tbody',null,d.documenti.map(function(x){return pf_riga_inviare(x,d.email_configurata);}))
  ]);
  var avv=d.email_configurata?[]:[E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Email non configurate. '}),'Servono BREVO_API_KEY ed EMAIL_MITTENTE in Impostazioni > Variabili: finché mancano, l’invio non è possibile.'])])];
  pg.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},[titolo,E('span',{class:'sp'}),E('span',{class:'mut',text:d.documenti.length===1?'1 da inviare':d.documenti.length+' da inviare'})])
  ].concat(avv).concat([
    E('p',{class:'mut pf-nota',text:'Il numero è già assegnato e il PDF è pronto: "Invia email" manda la proforma al cliente e porta la task in "pf inviata". Un secondo clic non rimanda l’email.'}),
    E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle proforme approvate da inviare',tabindex:'0'},tab)
  ])));
}
function pf_disegna_approvare(pg,d){
  if(!d.attivo){pg.appendChild(vuoto('Il flusso proforme è spento','Si accende da Impostazioni > Variabili (PROFORME_FLUSSO_ATTIVO).','fatture'));return;}
  if(!d.configurato){pg.appendChild(vuoto('Flusso proforme non configurato','Servono ClickUp e le liste dei progetti (PROFORME_LISTE) in Impostazioni > Variabili.','fatture'));return;}
  pf_avvisi_liste(d).forEach(function(n){pg.appendChild(n);});
  if(d.vecchio)pg.appendChild(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: i dati vengono dalla memoria e potrebbero non essere aggiornati.'}));
  if(!d.proforme.length){pg.appendChild(vuoto('Nessuna proforma da approvare','Compaiono qui i progetti con la casella proforma attiva, un pubTrackId e un cliente collegato.','fatture'));return;}
  var somma=d.proforme.reduce(function(s,p){return s+p.totale;},0);
  var corpo=E('tbody',null,d.proforme.map(pf_riga));
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Proforme da approvare'}),
    E('thead',null,E('tr',null,['N.','Progetto','Cliente'].map(function(h){return E('th',{scope:'col',text:h});}).concat([E('th',{scope:'col',class:'n',text:'Totale'})]).concat(['Attività','Problemi','Azioni'].map(function(h){return E('th',{scope:'col',text:h});})))),
    corpo
  ]);
  pg.appendChild(E('div',{class:'card sp0'},[
    E('div',{class:'h'},[pf_etichetta(d.proforme.length),E('span',{class:'sp'}),E('span',{class:'mut',text:'Totale '+euro2(somma)})]),
    E('p',{class:'mut pf-nota',id:'pf-nota',text:PF_NOTA+' I numeri B1, B2… sono solo l’ordine di questo elenco (dalla richiesta più vecchia), non numeri di documento.'}),
    E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle proforme da approvare',tabindex:'0'},tab)
  ]));
  annuncia(pf_etichetta(d.proforme.length),false);
}
/** Messaggio dopo "Crea proforma": dice se il progetto è già tra le da approvare o se la casella era già a posto (nessuna scrittura). */
function pf_crea_esito(r){
  if(r&&r.esito==='gia_creata')return 'La proforma di questo progetto risulta già creata: nessuna scrittura.';
  if(r&&r.esito==='gia_richiesta')return 'La casella proforma era già attiva: il progetto è tra le proforme da approvare.';
  if(r&&r.in_elenco===true)return 'Proforma creata: il progetto è tra le proforme da approvare. Il numero si assegna con Approva.';
  return 'Casella proforma attivata in ClickUp. Se il progetto non compare tra le proforme da approvare, aggiorna l’elenco.';
}
function pf_crea(b){
  pf_conferma('Crea la proforma di '+b.progetto,'Il progetto va subito tra le proforme da approvare, senza aspettare i 5 minuti: la casella proforma si attiva in ClickUp. Non si consuma nessun numero: il numero vero si assegna solo con Approva. Totale: '+euro2(b.totale)+'.','Crea proforma',
    function(){return chiama('POST','/proforme/'+enc(b.task_id)+'/crea',{});},
    function(r){chiudiModale();avviso(pf_crea_esito(r));carica();});
}
function pf_riga_bozza(b,spento){
  var etichette=(b.problemi||[]).map(function(k){return PF_PROBLEMI_BOZZA[k]||k;});
  var stato=PF_STATO_BOZZA[b.stato];
  var crea=E('button',{type:'button',class:'btn sm pri','aria-label':'Crea proforma di '+b.progetto,'aria-haspopup':'dialog',on:{click:function(){pf_crea(b);}},text:'Crea proforma'});
  if(spento||!b.creabile){crea.disabled=true;crea.setAttribute('aria-describedby',spento?'pf-bozze-spento':'pf-bozze-nota');}
  return E('tr',{'data-id':b.task_id},[
    E('td',{text:b.progetto}),
    E('td',null,b.cliente?T(b.cliente):E('span',{class:'mut',text:'non letto da ClickUp'})),
    E('td',{class:'n num',text:euro2(b.firmato_per)}),
    E('td',{class:'n num'},b.valorepf===null||b.valorepf===undefined?E('span',{class:'mut',text:'sulle sottotask'}):T(euro2(b.valorepf))),
    E('td',{class:'n num',text:euro2(b.totale)}),
    E('td',null,[puntoBiz(b.attivita),b.attivita_nome||nomeBiz(b.attivita)]),
    E('td',null,(stato||etichette.length)?E('div',{class:'row w'},(stato?[tag(stato,'verde')]:[]).concat(etichette.map(function(t){return tag(t,'ambra');}))):E('span',{class:'mut',text:'Nessuno'})),
    E('td',null,crea)
  ]);
}
/** Sezione "Bozze da creare": progetti nello stato "da creare pf" da controllare e avviare. b nullo = la lettura non è riuscita (si dice, con "Riprova"). */
function pf_disegna_bozze(pg,b,avvisiListe){
  var titolo=E('h2',{class:'pf-h2',text:'Bozze da creare'});
  if(!b){var c=E('div');pg.appendChild(c);pf_errore(c,{message:'Le bozze da creare non si leggono.'},function(){carica();});return;}
  if(!b.configurato)return;
  if(avvisiListe)pf_avvisi_liste(b).forEach(function(n){pg.appendChild(n);});
  var spento=!b.attivo;
  var righe=b.bozze||[];
  var testa=E('div',{class:'h'},[titolo,E('span',{class:'sp'}),E('span',{class:'mut',text:righe.length===1?'1 bozza':righe.length+' bozze'})]);
  var avv=spento?[E('p',{class:'err',id:'pf-bozze-spento',role:'status'},[I('allarme'),E('span',null,[E('b',{text:'Flusso proforme spento. '}),'"Crea proforma" è disattivato finché n8n è acceso: si accende da Impostazioni > Variabili (PROFORME_FLUSSO_ATTIVO) quando n8n è spento.'])])]:[];
  var nota=E('p',{class:'mut pf-nota',id:'pf-bozze-nota',text:'Sono i progetti nello stato "da creare pf". "Crea proforma" attiva la casella proforma del progetto in ClickUp (come Inviapf) e la proforma compare subito tra quelle da approvare; non si assegna nessun numero. Serve un cliente collegato e il pubTrackId.'});
  if(!righe.length){pg.appendChild(E('div',{class:'card sp0'},[testa].concat(avv).concat([nota,E('p',{class:'mut pf-nota',text:'Nessun progetto è nello stato "da creare pf".'})])));return;}
  var tab=E('table',{class:'tbl pf-t'},[
    E('caption',{class:'sr',text:'Bozze di proforma da creare'}),
    E('thead',null,E('tr',null,[['Progetto',0],['Cliente',0],['Firmato per',1],['valorepf',1],['Totale',1],['Attività',0],['Stato e problemi',0],['Azioni',0]].map(function(h){return E('th',{scope:'col',class:h[1]?'n':'',text:h[0]});}))),
    E('tbody',null,righe.map(function(x){return pf_riga_bozza(x,spento);}))
  ]);
  if(b.vecchio)avv.push(E('p',{class:'mut',role:'status',text:'ClickUp non risponde: i dati vengono dalla memoria e potrebbero non essere aggiornati.'}));
  pg.appendChild(E('div',{class:'card sp0'},[testa].concat(avv).concat([nota,E('div',{class:'scroll pf-scorri',role:'region','aria-label':'Tabella delle bozze da creare',tabindex:'0'},tab)])));
}
function pf_disegna(d,di,bz){
  var pg=pagina('Proforme da approvare',[btn('Aggiorna',function(){carica();},'','riapri','Aggiorna')],'progetti con la casella proforma attiva in ClickUp, e proforme approvate che aspettano l’email');
  pf_disegna_approvare(pg,d);
  pf_disegna_bozze(pg,bz,!d.attivo);
  if(di)pf_disegna_inviare(pg,di);
  else{var c=E('div');pg.appendChild(c);pf_errore(c,{message:'Le proforme approvate da inviare non si leggono.'},function(){carica();});}
}
function proformePagina(){
  if(!puo('proforme')){var p0=pagina('Proforme da approvare');p0.appendChild(vuoto('Non disponibile per il tuo ruolo','','lucchetto'));return Promise.resolve();}
  return api('/proforme/da-approvare').then(function(d){
    S.badge.proforme=d.attivo&&d.configurato?d.totale:0;
    // Le approvate da inviare: un guasto qui non toglie la tabella delle proforme da approvare (si dice sotto, con "Riprova").
    // Le bozze da creare: stessa regola, un guasto qui non toglie le altre tabelle.
    return api('/proforme/bozze').catch(function(e){if(e&&e.status===401)throw e;return null;}).then(function(bz){
      return api('/proforme/da-inviare').catch(function(e){if(e&&e.status===401)throw e;return null;}).then(function(di){
        pf_disegna(d,di,bz);
        menu();
        sdi_approvate(); // fattura (#111.1): sotto l'elenco, le proforme approvate da incassare e fatturare (modulo sdi_, src/ui/fattura-sdi.ts)
      });
    });
  }).catch(function(e){
    if(e&&e.dati&&e.dati.rifai_login){riautentica(e.dati);return;} // OTP scaduto (#112): si apre la riautenticazione, non l'errore generico
    var pg=pagina('Proforme da approvare');
    var c=E('div');pg.appendChild(c);
    pf_errore(c,e,function(){carica();});
  });
}
`;

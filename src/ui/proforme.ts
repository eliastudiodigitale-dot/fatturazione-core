// Proforme da approvare (flusso proforme P1 e P2, #103, #105, solo owner): voce di menu con il numero in attesa, pagina #/proforme con la tabella dei progetti
// che hanno la casella "proforma" vera in ClickUp (B#, progetto, cliente, totale, attività, problemi). Anteprima (P2): apre una finestra con il documento
// generato dal servizio in un iframe con sandbox vuoto (nessuno script, nessun accesso alla pagina del portale). P3 (#110): Approva (conferma, poi il numero
// assegnato e il riquadro delle note facoltative con "Invia email" ancora disattivato: arriva con P4) e Rifiuta (conferma, nessun numero consumato).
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
/** Dopo Approva: il numero assegnato, le note facoltative (solo nel corpo dell'email, mai nel PDF) e "Invia email" ancora spento fino a P4. */
function pf_approvata(p,r){
  var st=E('p',{class:'pf-st mut',id:'pf-nst',role:'status','aria-live':'polite'});
  var er=E('p',{class:'pf-er',id:'pf-ner',role:'alert'});
  var area=E('textarea',{id:'pf-note',rows:'6',maxlength:String(PF_NOTE_MAX),'aria-describedby':'pf-note-h pf-nst pf-ner'});
  var corso=false;
  var salva=E('button',{type:'button',class:'btn',text:'Salva note'});
  salva.addEventListener('click',function(){
    if(corso)return;
    corso=true;salva.disabled=true;er.textContent='';st.textContent='Salvataggio…';
    chiama('POST','/proforme/'+enc(p.task_id)+'/note',{testo:area.value}).then(function(){corso=false;salva.disabled=false;st.textContent=area.value.trim()?'Note salvate.':'Nessuna nota.';},function(e){
      corso=false;salva.disabled=false;st.textContent='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      er.textContent=pf_msg(e);
    });
  });
  var email=E('button',{type:'button',class:'btn pri',disabled:true,'aria-describedby':'pf-email-h',text:'Invia email'});
  var corpo=E('div',{class:'col'},[
    E('p',{text:(r.gia_completa?'Questa proforma era già stata approvata. ':'Proforma approvata. ')+'Numero assegnato: '+r.numero+'. Il PDF è pronto e la task è nella lista "proforme e fatture".'}),
    campo('Note per il cliente (facoltative)',area,'l'),
    E('p',{class:'mut',id:'pf-note-h',text:'Le note vanno solo nel corpo dell’email, non nel PDF. Restano nella memoria del servizio finché l’email non parte: se chiudi questa finestra senza salvarle si perdono.'}),
    st,er,
    E('div',{class:'row w'},[salva,email,E('span',{class:'sp'}),E('button',{type:'button',class:'btn',on:{click:function(){chiudiModale();}},text:'Chiudi'})]),
    E('p',{class:'mut',id:'pf-email-h',text:'L’invio dell’email arriva con il prossimo passo: per ora la proforma è approvata e il PDF è pronto.'})
  ]);
  modale('Proforma '+r.numero+' approvata',corpo,[]);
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
    E('td',null,[puntoBiz(p.attivita_nome),p.attivita_nome||p.attivita]),
    E('td',null,etichette.length?E('div',{class:'row w'},etichette.map(function(t){return tag(t,'ambra');})):E('span',{class:'mut',text:'Nessuno'})),
    E('td',null,az)
  ]);
}
function pf_disegna(d){
  var pg=pagina('Proforme da approvare',[btn('Aggiorna',function(){carica();},'','riapri','Aggiorna')],'progetti con la casella proforma attiva in ClickUp; nessun numero di documento è ancora stato assegnato');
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
function proformePagina(){
  if(!puo('proforme')){var p0=pagina('Proforme da approvare');p0.appendChild(vuoto('Non disponibile per il tuo ruolo','','lucchetto'));return Promise.resolve();}
  return api('/proforme/da-approvare').then(function(d){
    S.badge.proforme=d.attivo&&d.configurato?d.totale:0;
    pf_disegna(d);
    menu();
  }).catch(function(e){
    var pg=pagina('Proforme da approvare');
    var c=E('div');pg.appendChild(c);
    pf_errore(c,e,function(){carica();});
  });
}
`;

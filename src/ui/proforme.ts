// Proforme da approvare (flusso proforme P1 e P2, #103, #105, solo owner): voce di menu con il numero in attesa, pagina #/proforme con la tabella dei progetti
// che hanno la casella "proforma" vera in ClickUp (B#, progetto, cliente, totale, attività, problemi). Anteprima (P2): apre una finestra con il documento
// generato dal servizio in un iframe con sandbox vuoto (nessuno script, nessun accesso alla pagina del portale); Approva e Rifiuta ci sono ma sono disattivati
// (P3). I dati si leggono da ClickUp a ogni apertura e non si salvano in nessun posto del browser (#65).
// Convenzioni: prefisso pf_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Accessibilità (docs/accessibilita.md): tabella con caption e th scope, i problemi sono scritti a parole (mai solo un colore), i pulsanti disattivati
// spiegano il perché con aria-describedby, la tabella scorre in orizzontale su schermi stretti in una regione raggiungibile da tastiera. La finestra
// dell'anteprima è quella del portale (modale: titolo, fuoco sul pulsante Chiudi, Tab che non esce, Esc chiude, il fuoco torna al pulsante Anteprima); l'iframe ha
// un titolo e tabindex 0 per scorrerlo con le frecce (Tab lo lascia).
export const PROFORME = String.raw`
// ---------------------------------------------------------------- Proforme da approvare
var PF_CAMPI={pubTrackId:'pubTrackId',proforma:'proforma',pfCreata:'pf-creata',cliente:'cliente',firmatoPer:'Firmato per'};
var PF_PROBLEMI={email_mancante:'Email mancante',totale_zero:'Totale zero',business_non_riconosciuto:'Business non riconosciuto'};
var PF_NOTA='Approvazione e rifiuto arrivano nel prossimo passo.';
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
  }).catch(function(e){if(e&&e.status===401&&S.oggiVivo)segnaScaduta();});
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
  var url='/dashboard/api/proforme/'+enc(p.task_id)+'/anteprima';
  var stato=E('p',{class:'mut',role:'status',text:'Caricamento dell’anteprima…'});
  var fr=E('iframe',{class:'pf-fr',src:url,sandbox:true,title:'Anteprima della proforma '+p.numero,tabindex:'0',referrerpolicy:'no-referrer'});
  fr.addEventListener('load',function(){stato.textContent='Caricamento terminato: nel riquadro c’è l’anteprima, oppure il motivo per cui non è disponibile.';});
  modale('Anteprima proforma '+p.numero,E('div',{class:'col'},[E('p',{class:'mut',text:'Questo è il documento come sarà il PDF. Il numero è solo un segnaposto: il numero vero si assegna all’approvazione.'}),stato,fr]),[{testo:'Chiudi'}]);
  var dlg=$('#modale .sc2');
  if(dlg)dlg.classList.add('pf-ant');
}
function pf_riga(p){
  var etichette=(p.problemi||[]).map(function(k){return PF_PROBLEMI[k]||k;});
  var az=E('div',{class:'row w'},[
    E('button',{type:'button',class:'btn sm','aria-label':'Anteprima proforma '+p.numero,'aria-haspopup':'dialog',on:{click:function(){pf_anteprima(p);}},text:'Anteprima'})
  ].concat(['Approva','Rifiuta'].map(function(t){
    return E('button',{type:'button',class:'btn sm',disabled:true,'aria-label':t+' proforma '+p.numero,'aria-describedby':'pf-nota',title:PF_NOTA,text:t});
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

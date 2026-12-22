// Impostazioni > Sicurezza (#157.5, #161, solo owner): chiave principale di cifratura e rotazione. La pagina mostra solo i NUMERI dei kid e i conteggi dei valori
// cifrati: mai una chiave. La chiave nuova la aggiunge Elia al file sul server (guida docs/sicurezza/chiave-principale.md); da qui si attiva il kid nuovo e parte la
// ri-cifratura in background. Ogni azione chiede l'OTP degli ultimi 5 minuti (gestito da fallita/riautentica, #112).
// Convenzioni: prefisso imp_sic_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
export const IMP_SICUREZZA = String.raw`
// ---------------------------------------------------------------- Impostazioni > Sicurezza
function imp_sic_non_caricata(corpo,e,riprova){
  corpo.textContent='';
  if(e&&e.dati&&e.dati.rifai_login){fallita(e);}
  var m=e&&e.status===503?'La chiave di cifratura non è configurata: il servizio non può cifrare i segreti.':(e&&e.message?e.message:String(e));
  corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a leggere lo stato della chiave. '}),m]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
function imp_sic_n(n,uno,molti){return n+' '+(n===1?uno:molti);}
function imp_sic_disegna(C){
  var s=C.stato,r=s.ricifratura||{},inCorso=r.stato==='in_corso';
  C.corpo.textContent='';
  var problema=s.kid_senza_chiave.length>0;
  var stato=problema?tag('Da risolvere','rosso'):inCorso?tag('Ri-cifratura in corso','ambra'):s.da_ri_cifrare>0?tag('Da ri-cifrare','ambra'):tag('Tutto cifrato con la chiave attiva','verde');
  var righe=s.valori_per_kid.map(function(k){
    var attiva=k.kid===s.kid_attivo;
    return E('div',{class:'li'},[
      E('div',{class:'tt'},[E('b',{text:'Chiave '+k.kid}),E('span',{text:imp_sic_n(k.valori,'valore cifrato','valori cifrati')})]),
      attiva?tag('Attiva','verde'):null,
      !k.chiave_presente?tag('Chiave mancante nel file','rosso'):null,
      (!attiva&&k.chiave_presente&&k.valori===0&&!k.serve_export_fino_al&&!s.kid_export_incerto)?tag('Non più usata: puoi toglierla dal file','blu'):null,
      (!attiva&&s.kid_export_incerto&&!k.serve_export_fino_al)?tag('Non toglierla: archivio su B2 da riallineare','ambra'):null,
      (!attiva&&k.serve_export_fino_al)?tag('Serve per l’archivio su B2 fino al '+data(k.serve_export_fino_al)+': non toglierla','ambra'):null
    ]);
  });
  var avvisi=[];
  if(problema)avvisi.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Chiave mancante. '}),'Nel database ci sono valori cifrati con la chiave '+s.kid_senza_chiave.join(', ')+' che non è nel file del servizio. Non vengono toccati. Ripristina la chiave dalla copia di riserva (guida docs/sicurezza/chiave-principale.md, sezione Ripristino).'])]));
  if(r.stato==='errore')avvisi.push(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,'La ri-cifratura non è finita: '+imp_sic_n(r.errori,'valore non decifrabile','valori non decifrabili')+', '+imp_sic_n(r.saltati,'saltato','saltati')+'. Controlla gli avvisi e riprova.')]));
  if(r.stato==='finita'&&s.kid_non_piu_usati.length>0)avvisi.push(E('div',{class:'row w',role:'status'},[tag('Completata','verde'),E('span',{text:'Ri-cifratura completata ('+imp_sic_n(r.fatti,'valore','valori')+'). Ora puoi togliere dal file la chiave '+s.kid_non_piu_usati.join(', ')+'.'})]));
  if(inCorso)avvisi.push(E('div',{class:'mut',role:'status',text:'Ri-cifrati '+r.fatti+' di '+r.da_fare+'. La pagina si aggiorna da sola.'}));
  var altri=s.kid_disponibili.filter(function(k){return k!==s.kid_attivo;});
  var scelta=sel('imp-sic-kid',s.kid_disponibili.map(function(k){return [String(k),'Chiave '+k+(k===s.kid_attivo?' (attiva)':'')];}),String(altri.length?altri[altri.length-1]:s.kid_attivo));
  var vai=btn('Attiva e ri-cifra',function(){
    var kid=Number(scelta.value);
    var testo=kid===s.kid_attivo?'Ri-cifra i valori che usano ancora altre chiavi, con la chiave '+kid+'.':'Da ora i valori nuovi si cifrano con la chiave '+kid+' e quelli già salvati vengono ri-cifrati in background. La vecchia chiave resta nel file finché non l’hai tolta tu.';
    chiedi('Attivare la chiave '+kid+'?',testo,'Attiva e ri-cifra',function(){
      C.occupata=true;vai.disabled=true;
      chiama('POST','/impostazioni/sicurezza/chiave/attiva',{kid:kid}).then(function(nuovo){
        C.occupata=false;C.stato=nuovo;avviso('Chiave '+kid+' attivata: ri-cifratura avviata');imp_sic_disegna(C);
      },function(e){
        C.occupata=false;vai.disabled=false;fallita(e);
      });
    });
  },'pri');
  vai.disabled=C.occupata||inCorso||problema||s.kid_disponibili.length===0||(s.da_ri_cifrare===0&&scelta.value===String(s.kid_attivo));
  scelta.addEventListener('change',function(){vai.disabled=C.occupata||inCorso||problema||(s.da_ri_cifrare===0&&scelta.value===String(s.kid_attivo));});
  scelta.disabled=inCorso;
  C.corpo.appendChild(E('section',{class:'card sp0','aria-labelledby':'imp-sic-t'},[
    E('div',{class:'h'},[E('span',{id:'imp-sic-t',text:'Chiave principale di cifratura'}),E('span',{class:'sp'}),stato]),
    E('div',{class:'b col'},[
      E('p',{class:'mut',text:'Cifra tutti i segreti salvati dal portale (chiavi di ClickUp, Stripe, Brevo e simili). Sta in un file di sola lettura sul server, con una copia di riserva cifrata fuori dal server. Qui si vedono solo i numeri delle chiavi, mai le chiavi.'}),
      E('div',{class:'mut',text:'Chiave attiva: '+s.kid_attivo+(s.scelto_dal_portale?' (scelta da questa pagina)':' (quella del file)')+'. Chiavi nel file: '+s.kid_disponibili.join(', ')+'.'})
    ].concat(avvisi))
  ]));
  var tenute=(s.kid_trattenuti_export||[]).map(function(x){return 'chiave '+x.kid+' fino al '+data(x.fino_al);});
  if(s.kid_export_incerto)C.corpo.appendChild(E('div',{class:'card'},E('div',{class:'b',role:'note',text:'Non togliere nessuna chiave dal file: l’archivio su B2 non ha copiato ancora nulla o non concorda con il database (per esempio dopo un ripristino), quindi non si sa quali chiavi servano. Guida docs/migrazione-011.md.'})));
  if(tenute.length)C.corpo.appendChild(E('div',{class:'card'},E('div',{class:'b',role:'note',text:'Da tenere nel file: '+tenute.join(', ')+'. I file dell’archivio su B2 restano per 12 mesi e si aprono solo con la chiave con cui sono stati scritti.'})));
  C.corpo.appendChild(E('section',{class:'card sp0','aria-labelledby':'imp-sic-v'},[
    E('div',{class:'h'},E('span',{id:'imp-sic-v',text:'Valori cifrati per chiave'})),
    righe.length?E('div',{class:'b'},righe):E('div',{class:'b'},vuoto('Nessun segreto salvato','Quando salvi un segreto da Impostazioni > Variabili compare qui.','lucchetto'))
  ]));
  C.corpo.appendChild(E('section',{class:'card sp0','aria-labelledby':'imp-sic-r'},[
    E('div',{class:'h'},E('span',{id:'imp-sic-r',text:'Ruotare la chiave'})),
    E('div',{class:'b col'},[
      E('ol',null,[
        E('li',{text:'Sul server aggiungi una chiave nuova al file (comando nella guida docs/sicurezza/chiave-principale.md). Il servizio la rileva da solo entro un minuto circa.'}),
        E('li',{text:'Scegli qui la chiave nuova e premi «Attiva e ri-cifra»: i valori vengono convertiti in background, anche dopo un riavvio.'}),
        E('li',{text:'A conversione finita togli la vecchia chiave dal file e riavvia il servizio solo quando compare «puoi toglierla dal file»: se è servita per l’archivio su B2 va tenuta circa 12 mesi.'})
      ]),
      campo('Chiave da attivare',scelta),
      E('div',{class:'row'},vai)
    ])
  ]));
  imp_sic_attendi(C);
}
/** Finché la ri-cifratura è in corso la pagina si aggiorna ogni 3 secondi; si ferma da sola se si esce dalla pagina. */
function imp_sic_attendi(C){
  if(C.timer){clearTimeout(C.timer);C.timer=null;}
  if(!C.stato.ricifratura||C.stato.ricifratura.stato!=='in_corso')return;
  C.timer=setTimeout(function(){
    if(!document.body.contains(C.corpo))return;
    api('/impostazioni/sicurezza/chiave',undefined,{senzaLogin:true}).then(function(s){
      if(!document.body.contains(C.corpo))return;
      var prima=C.stato.ricifratura.stato;
      C.stato=s;
      if(prima==='in_corso'&&s.ricifratura.stato!=='in_corso')annuncia(s.ricifratura.stato==='finita'?'Ri-cifratura completata':'Ri-cifratura terminata con errori',s.ricifratura.stato!=='finita');
      imp_sic_disegna(C);
    },function(){annuncia('Aggiornamento automatico fermato: ricarica la pagina per vedere lo stato',true);});
  },3000);
}
function imp_sicurezza(corpo){
  var C={corpo:corpo,stato:null,occupata:false,timer:null};
  function carica2(){
    corpo.textContent='';
    corpo.appendChild(E('div',{class:'b','aria-busy':'true'},E('div',{class:'sr',role:'status',text:'Caricamento dello stato della chiave…'})));
    return api('/impostazioni/sicurezza/chiave').then(function(s){C.stato=s;imp_sic_disegna(C);},function(e){imp_sic_non_caricata(corpo,e,carica2);});
  }
  return carica2();
}
`;

// Impostazioni > Fatturazione (#104, #105, solo owner): dati dello studio (intestazione, IBAN, testo fiscale) e logo dei documenti.
// Convenzioni: prefisso imp_fat_, nessun backtick né "${" (è String.raw), DOM solo con E/T, niente stili in linea (docs/portale-convenzioni.md).
// Sono dati dello studio e non di terzi: stanno in chiaro nel DB e la pagina li mostra (nessun segreto qui). Il Salva chiede l'OTP degli ultimi 5 minuti (#112, #118,
// gestito da fallita/riautentica) e NON riavvia il servizio. Il logo si carica con un campo file e FileReader: il browser manda solo il data URI,
// il servizio controlla tipo, contenuto e dimensione; l'anteprima è un <img> con data: (la CSP del portale ammette solo data: per le immagini).
// Accessibilità: ogni campo ha la sua etichetta, gli errori sono accanto al campo (role alert, aria-invalid, aria-describedby), la riuscita si annuncia.
export const IMP_FATTURAZIONE = String.raw`
// ---------------------------------------------------------------- Impostazioni > Fatturazione
var IMP_FAT_TIPI_LOGO=['image/png','image/jpeg','image/webp'];
/** Campi lunghi (più righe visibili): il testo fiscale. */
var IMP_FAT_LUNGHI={testo_fiscale:true};
/** Suggerimenti sotto il campo. */
var IMP_FAT_AIUTI={
  citta:'Compare accanto alla data del documento: «Città, lì 14/12/2026».',
  iban:'Si controlla la cifra di controllo; gli spazi non contano.',
  testo_fiscale:'La frase di legge in fondo al documento (regime fiscale, ritenuta).',
  telefono:'Facoltativo.',email:'Facoltativo.',pec:'Facoltativa.'
};
function imp_fat_kb(byte){return (Math.round(byte/100)/10).toLocaleString('it-IT')+' KB';}
function imp_fat_errore(box,msg,ctrl){
  box.textContent='';
  if(ctrl)ctrl.removeAttribute('aria-invalid');
  if(!msg)return;
  box.appendChild(E('div',{class:'imp-err'},[I('allarme','s'),E('span',{text:msg})]));
  if(ctrl)ctrl.setAttribute('aria-invalid','true');
}
/** Errore di caricamento con Riprova. */
function imp_fat_non_caricata(corpo,e,riprova){
  corpo.textContent='';
  if(e&&e.dati&&e.dati.rifai_login){fallita(e);}
  corpo.appendChild(E('div',{class:'err',role:'alert'},[I('allarme'),E('span',null,[E('b',{text:'Non riesco a caricare i dati dello studio. '}),e&&e.message?e.message:String(e)]),E('span',{class:'sp'}),btn('Riprova',riprova,'sm')]));
}
/** Scheda dei dati dello studio: un campo per voce del catalogo del servizio, Salva solo se qualcosa è cambiato. */
function imp_fat_dati(C){
  var campi=C.stato.campi||[],dati=C.stato.dati||{},rif={},ctrls={},boxes={};
  var generale=E('div',{role:'alert',id:'imp-fat-e'});
  var salvaBtn=btn('Salva',salva,'pri');
  var annullaBtn=btn('Annulla modifiche',annulla,'ghost');
  var righe=campi.map(function(c){
    var id='imp-fat-c-'+c.chiave,idE='imp-fat-e-'+c.chiave,idA='imp-fat-a-'+c.chiave;
    var lungo=IMP_FAT_LUNGHI[c.chiave]===true;
    var v=dati[c.chiave]||'';
    var ctrl=lungo?E('textarea',{id:id,rows:'4',maxlength:String(c.lunghezza_max),spellcheck:'false'},v):inp(id,v,'text',{maxlength:String(c.lunghezza_max),autocomplete:'off',spellcheck:'false'});
    ctrl.setAttribute('aria-describedby',idA+' '+idE);
    if(c.obbligatorio)ctrl.setAttribute('aria-required','true');
    var box=E('div',{role:'alert',id:idE});
    ctrls[c.chiave]=ctrl;boxes[c.chiave]=box;rif[c.chiave]=v;
    ctrl.addEventListener('input',aggiorna);
    return E('div',{class:'col'},[
      E('label',{class:'f'},[E('span',{text:c.etichetta+(c.obbligatorio?' (obbligatorio)':'')}),ctrl]),
      IMP_FAT_AIUTI[c.chiave]?E('div',{class:'mut',id:idA,text:IMP_FAT_AIUTI[c.chiave]}):E('span',{id:idA}),
      box
    ]);
  });
  function corrente(){var o={};campi.forEach(function(c){o[c.chiave]=ctrls[c.chiave].value.trim();});return o;}
  function sporco(){var o=corrente();return campi.some(function(c){return o[c.chiave]!==rif[c.chiave];});}
  function aggiorna(){salvaBtn.disabled=C.occupata||!sporco();annullaBtn.disabled=C.occupata||!sporco();}
  function annulla(){campi.forEach(function(c){ctrls[c.chiave].value=rif[c.chiave];imp_fat_errore(boxes[c.chiave],'',ctrls[c.chiave]);});imp_fat_errore(generale,'');aggiorna();}
  function salva(){
    if(C.occupata||!sporco())return;
    C.occupata=true;aggiorna();imp_fat_errore(generale,'');
    campi.forEach(function(c){imp_fat_errore(boxes[c.chiave],'',ctrls[c.chiave]);});
    chiama('PUT','/impostazioni/studio',{dati:corrente()}).then(function(nuovo){
      C.occupata=false;C.stato=nuovo;
      avviso('Dati dello studio salvati');
      imp_fat_disegna(C);
    },function(e){
      C.occupata=false;aggiorna();
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      var per=e&&e.dati&&e.dati.campi,primo=null;
      if(per){campi.forEach(function(c){if(per[c.chiave]){imp_fat_errore(boxes[c.chiave],per[c.chiave],ctrls[c.chiave]);if(!primo)primo=ctrls[c.chiave];}});}
      if(primo){primo.focus();annuncia('Alcuni campi non sono validi',true);}
      else imp_fat_errore(generale,e&&e.message?e.message:String(e));
    });
  }
  var mancanti=C.stato.mancanti||[];
  var stato=C.stato.completo?tag('Completi','verde'):tag('Incompleti','ambra');
  var esito=C.stato.completo?'I dati sono completi: l’anteprima delle proforme può essere generata.':'Mancano dati obbligatori: finché non sono compilati l’anteprima delle proforme non si genera. Da compilare: '+mancanti.join(', ')+'.';
  var scheda=E('section',{class:'card sp0','aria-labelledby':'imp-fat-t'},[
    E('div',{class:'h'},[E('span',{id:'imp-fat-t',text:'Dati dello studio'}),E('span',{class:'sp'}),stato]),
    E('div',{class:'b col'},[
      E('p',{class:'mut',text:'Compaiono nell’intestazione, nel bonifico e nel piede dei documenti. Sono dati dello studio, non di terzi: si salvano in chiaro nel database. Salvare non riavvia il servizio.'}),
      E('p',{id:'imp-fat-esito',role:'status',text:esito}),
      E('div',{class:'campi'},righe),
      generale,
      E('div',{class:'row w'},[salvaBtn,annullaBtn]),
      C.stato.aggiornato_il?E('div',{class:'mut',text:'Ultimo salvataggio: '+data(C.stato.aggiornato_il)+(C.stato.aggiornato_da?' da '+C.stato.aggiornato_da:'')}):null
    ])
  ]);
  aggiorna();
  return scheda;
}
/** Scheda del logo: anteprima, scelta del file, rimozione. */
function imp_fat_logo(C){
  var max=C.stato.logo_max_byte||0,presente=C.stato.logo&&C.stato.logo.presente===true;
  var err=E('div',{role:'alert',id:'imp-fat-logo-e'});
  var file=E('input',{type:'file',id:'imp-fat-logo-f',accept:IMP_FAT_TIPI_LOGO.join(','),'aria-describedby':'imp-fat-logo-a imp-fat-logo-e'});
  function occupato(si){C.occupata=si;file.disabled=si;}
  function invia(uri){
    occupato(true);
    chiama('PUT','/impostazioni/studio/logo',{immagine:uri}).then(function(nuovo){
      occupato(false);C.stato=nuovo;avviso('Logo salvato');imp_fat_disegna(C);
    },function(e){
      occupato(false);file.value='';
      if(e&&e.dati&&e.dati.rifai_login){fallita(e);return;}
      imp_fat_errore(err,e&&e.message?e.message:String(e),file);
    });
  }
  file.addEventListener('change',function(){
    imp_fat_errore(err,'',file);
    var f=file.files&&file.files[0];
    if(!f)return;
    if(IMP_FAT_TIPI_LOGO.indexOf(f.type)<0){imp_fat_errore(err,'Il logo deve essere un’immagine PNG, JPEG o WebP (SVG non ammesso).',file);file.value='';return;}
    if(max&&f.size>max){imp_fat_errore(err,'Il logo è troppo grande: al massimo '+imp_fat_kb(max)+'.',file);file.value='';return;}
    var r=new FileReader();
    r.onload=function(){invia(String(r.result));};
    r.onerror=function(){imp_fat_errore(err,'Non riesco a leggere il file.',file);file.value='';};
    r.readAsDataURL(f);
  });
  function rimuovi(){
    chiedi('Togliere il logo?','I documenti nuovi non avranno il logo.','Togli',function(){
      occupato(true);
      chiama('DELETE','/impostazioni/studio/logo').then(function(nuovo){occupato(false);C.stato=nuovo;avviso('Logo tolto');imp_fat_disegna(C);},function(e){occupato(false);fallita(e);});
    });
  }
  return E('section',{class:'card sp0','aria-labelledby':'imp-fat-lt'},[
    E('div',{class:'h'},[E('span',{id:'imp-fat-lt',text:'Logo'}),E('span',{class:'sp'}),tag(presente?'Presente':'Non caricato',presente?'verde':'')]),
    E('div',{class:'b col'},[
      presente?E('img',{class:'imp-logo',src:C.stato.logo.data_uri,alt:'Logo attuale dei documenti'}):E('p',{class:'mut',text:'Nessun logo: i documenti si stampano senza.'}),
      E('label',{class:'f'},[E('span',{text:presente?'Sostituisci il logo':'Carica un logo'}),file]),
      E('div',{class:'mut',id:'imp-fat-logo-a',text:'PNG, JPEG o WebP, fino a '+imp_fat_kb(max)+'. Compare in alto a sinistra, in un cerchio di 72 pixel. SVG non ammesso.'}),
      err,
      presente?E('div',{class:'row'},btn('Togli il logo',rimuovi,'rosso')):null
    ])
  ]);
}
function imp_fat_disegna(C){
  C.corpo.textContent='';
  C.corpo.appendChild(imp_fat_dati(C));
  C.corpo.appendChild(imp_fat_logo(C));
}
function imp_fatturazione(corpo){
  var C={corpo:corpo,stato:null,occupata:false};
  function carica2(){
    corpo.textContent='';
    corpo.appendChild(E('div',{class:'b','aria-busy':'true'},E('div',{class:'sr',role:'status',text:'Caricamento dei dati dello studio…'})));
    return api('/impostazioni/studio').then(function(s){C.stato=s;imp_fat_disegna(C);},function(e){imp_fat_non_caricata(corpo,e,carica2);});
  }
  return carica2();
}
`;

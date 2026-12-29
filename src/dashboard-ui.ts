// Portale operativo (#46): pagina HTML, CSS e JavaScript senza librerie né risorse esterne (la CSP ammette solo questo nonce e lo stesso host).
// Il codice è diviso per sezione in src/ui/. Regole per chi modifica: niente backtick né "${" nei blocchi String.raw; i testi che arrivano dai dati
// entrano solo come nodi di testo (E, T); niente attributi style="" (la CSP li blocca); nessun dato di esempio: tutto arriva dall'API.
import { CSS } from './ui/stile.js';
import { NUCLEO } from './ui/nucleo.js';
import { OTP } from './ui/otp.js';
import { GRAFICI } from './ui/grafici.js';
import { WIDGET } from './ui/widget.js';
import { OGGI } from './ui/oggi.js';
import { VISTE_ESPANSE } from './ui/espansi.js';
import { TICKET } from './ui/ticket.js';
import { CRM } from './ui/crm.js';
import { FATTURE } from './ui/fatture.js';
import { FAT_PAGAMENTI } from './ui/fat-pagamenti.js';
import { IMPOSTAZIONI } from './ui/impostazioni.js';
import { IMP_VARIABILI } from './ui/imp-variabili.js';
import { IMP_SICUREZZA } from './ui/imp-sicurezza.js';
import { IMP_BUSINESS } from './ui/imp-business.js';
import { IMP_FATTURAZIONE } from './ui/imp-fatturazione.js';
import { IMP_PROFORME } from './ui/imp-proforme.js';
import { AVVISI } from './ui/avvisi.js';
import { PROFORME } from './ui/proforme.js';
import { FATTURA_SDI } from './ui/fattura-sdi.js';
import { NOTA_CREDITO } from './ui/nota-credito.js';

const AVVIO = String.raw`
/**
 * Disegna la pagina della rotta corrente. carica(true) e' quello della barra dell'indirizzo (hashchange): se la pagina Oggi e' gia' montata (S.oggiVivo)
 * non si ridisegna, si apre o si chiude solo il pannello di espansione (#/oggi/w/<widget>[/<parametro>]). Gli altri chiamanti (Aggiorna, Riprova...) ricaricano sempre.
 */
function carica(soloHash){
  var R=rotta();
  if(soloHash===true&&R.sez==='oggi'&&S.oggiVivo){
    if(R.sub==='w'){if(!apriEspanso(R.id,R.par)){ESP_CLIC=false;ESP_ORIG=null;history.replaceState(null,'','#/oggi');}}
    else chiudiEspanso();
    aggiornaTitolo(true);
    return;
  }
  S.oggiVivo=false;
  chiudiEspansoSubito();
  S.tasti=null;
  chiudiPop();
  if(!(R.sez==='fatture'&&R.sub))chiudiDrawer();
  chiudiModale();
  menu();
  aggiornaTitolo(true);
  var f=oggi;
  if(R.sez==='ticket')f=ticketPagina;
  else if(R.sez==='crm')f=R.sub==='lead'&&R.id?function(){return schedaLead(R.id);}:R.id?function(){return schedaCliente(R.id);}:R.sub==='trattative'?pipeline:R.sub==='dafare'?dafare:R.sub==='duplicati'?duplicati:clienti;
  else if(R.sez==='fatture')f=puo('fatture')?fatture:oggi;
  else if(R.sez==='report')f=report;
  else if(R.sez==='avvisi')f=avvisiPagina;
  else if(R.sez==='proforme')f=proformePagina;
  else if(R.sez==='impostazioni')f=impostazioni;
  caricamento(f===oggi);
  var p;try{p=f();}catch(e){errVista(e);return;}
  Promise.resolve(p).then(function(){var v=$('#vista');v.removeAttribute('aria-busy');v.classList.remove('vista-in');void v.offsetWidth;v.classList.add('vista-in');}).catch(errVista);
  window.scrollTo(0,0);
}
/** La riga «Numerazione ferma» in cima a ogni pagina (#210); finché c'è si ricontrolla ogni 30 secondi. */
function mostraFermo(m){
  var b=$('#fermo'),t=m||'';
  if(b.textContent!==t)b.textContent=t;
  b.hidden=!t;
  if(t)setTimeout(function(){api('/me').then(function(x){mostraFermo(x.numerazione_ferma);},function(){mostraFermo(t);});},30000);
}
function avvia(){
  Promise.all([api('/me'),api('/filtri'),api('/utenti').catch(function(){return {utenti:[]};}),api('/piani-sla')]).then(function(r){
    S.me=r[0];S.opz=r[1];S.utenti=r[2].utenti;S.piani=r[3];
    uniNomiBiz(r[3].nomi_business); // nomi delle attività letti da ClickUp (#159): /filtri e /piani-sla, ripiego all'id
    /* OTP step-up (#112): fino a quando vale, per l'orologio di questa pagina */
    S.otpFino=r[0].otp&&r[0].otp.attivo?(r[0].otp.valido?Date.now()+r[0].otp.residuo_s*1000:0):null;
    if(S.business&&S.opz.business.indexOf(S.business)<0)S.business='';
    disegnaBarra();
    mostraFermo(S.me.numerazione_ferma);
    window.addEventListener('hashchange',function(){carica(true);});
    $('#modale').addEventListener('click',function(ev){if(ev.target===this)chiudiModale();});
    carica();aggiornaBadge();
    setInterval(function(){if(otp_aperto())otp_verifica(true);else if(!(S.oggiVivo&&sessioneScaduta()))aggiornaBadge();},60000); // a popup aperto: /me in silenzio, così a sessione finita il velo diventa opaco; con Oggi scaduta niente conteggi
  }).catch(errVista);
}
avvia();
`;

const SCRIPT = ["'use strict';", NUCLEO, OTP, GRAFICI, WIDGET, OGGI, VISTE_ESPANSE, TICKET, CRM, FATTURE, FAT_PAGAMENTI, IMPOSTAZIONI, IMP_VARIABILI, IMP_SICUREZZA, IMP_BUSINESS, IMP_FATTURAZIONE, IMP_PROFORME, AVVISI, PROFORME, FATTURA_SDI, NOTA_CREDITO, AVVIO].join('\n');

/** Pagina completa; `nonce` è quello della Content-Security-Policy di questa risposta. */
export function paginaDashboard(nonce: string): string {
  return (
    `<!doctype html><html lang="it" data-tema="auto" data-densita="comoda"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><title>Gestione</title><style nonce="${nonce}">${CSS}</style></head><body>` +
    `<a class="salta" href="#vista">Vai al contenuto</a>` +
    `<div id="app"><nav id="lato" aria-label="Menu principale"></nav><div id="corpo"><header id="barra"></header><div id="fermo" class="fermo" role="alert" hidden></div><main id="vista" tabindex="-1"><div class="vuoto" role="status">Caricamento…</div></main></div></div>` +
    `<aside id="dettaglio" hidden></aside><div id="modale" hidden></div><div id="otp" hidden></div><div id="palette" hidden></div><div id="espanso" hidden></div><div id="avviso" hidden></div>` +
    `<div id="annuncio" class="sr" role="status" aria-live="polite"></div><div id="allarme" class="sr" role="alert"></div>` +
    `<script nonce="${nonce}">(function(){${SCRIPT}})();</script></body></html>`
  );
}

export const _perTest = { CSS, SCRIPT };

// Stile del portale: linguaggio visivo da prodotto professionale (IBM Plex Sans come PortaleSans, palette neutra fredda con un solo accento, card con bordo sottile e ombra leggera,
// icone Lucide, movimento discreto). Rosso, ambra e verde solo dove significano scadenza, priorità o esito. Chiaro, scuro o automatico.
// Regole per chi modifica: niente backtick né "${" qui dentro (è String.raw); nessun attributo style="" nella pagina (la CSP li blocca).
import { FONT_CSS } from './font.js';

const BASE = String.raw`
:root,html[data-tema="chiaro"]{
  --bg:#f5f6f8;--sup:#fff;--sup2:#fafbfc;--hov:#f3f4f7;--sel:#eef3ff;
  --line:#e7e9ee;--line2:#d6dae1;--ctl:#7f8a9d;
  --ink:#141a24;--ink2:#4a5365;--mut:#626d80;
  --acc:#2f6fed;--acc2:#2560d6;--accSoft:#edf3ff;--accInk:#1f4fb8;--onacc:#fff;
  --red:#d92d20;--redSoft:#fef3f2;--redInk:#b42318;
  --amb:#dc6803;--ambSoft:#fffaeb;--ambInk:#b54708;
  --grn:#079455;--grnSoft:#ecfdf3;--grnInk:#067647;
  --gry:#667085;--gryS:#f2f4f7;
  --side:#fbfbfc;--sideAct:#eceff4;
  --sh1:0 1px 2px rgba(16,24,40,.05);--sh2:0 2px 8px rgba(16,24,40,.07);--sh3:0 12px 32px rgba(16,24,40,.16),0 2px 6px rgba(16,24,40,.06);
  --r:6px;--rc:10px;--riga:10px;--fs:14px;--fs2:15px;
  --ch1:#2f6fed;--ch2:#8393ae;--ch3:#0f9a93;--ch4:#c97a1f;--ch5:#7a6fe0;--ch6:#5b6779;
}
html[data-tema="scuro"]{
  --bg:#0b0e13;--sup:#12161d;--sup2:#0f1318;--hov:#181d26;--sel:#15213a;
  --line:#212832;--line2:#2e3643;--ctl:#6a7586;
  --ink:#e9edf3;--ink2:#aeb7c6;--mut:#8792a3;
  --acc:#5b8def;--acc2:#7ba3f5;--accSoft:#14233f;--accInk:#9dbcf8;--onacc:#07101f;
  --red:#f0645a;--redSoft:#341a19;--redInk:#ff9b93;
  --amb:#f0a23a;--ambSoft:#33260f;--ambInk:#f6bf6d;
  --grn:#3fcf8e;--grnSoft:#102a1d;--grnInk:#6fe0ac;
  --gry:#98a2b3;--gryS:#1b212b;
  --side:#0f1318;--sideAct:#1a2029;
  --sh1:0 1px 2px rgba(0,0,0,.4);--sh2:0 2px 8px rgba(0,0,0,.4);--sh3:0 12px 32px rgba(0,0,0,.55),0 2px 6px rgba(0,0,0,.4);
  --ch1:#5b8def;--ch2:#5d6b82;--ch3:#35c4bb;--ch4:#f0a23a;--ch5:#9c92f0;--ch6:#8794a8;
}
@media (prefers-color-scheme:dark){
  html[data-tema="auto"]{
    --bg:#0b0e13;--sup:#12161d;--sup2:#0f1318;--hov:#181d26;--sel:#15213a;
    --line:#212832;--line2:#2e3643;--ctl:#6a7586;
    --ink:#e9edf3;--ink2:#aeb7c6;--mut:#8792a3;
    --acc:#5b8def;--acc2:#7ba3f5;--accSoft:#14233f;--accInk:#9dbcf8;--onacc:#07101f;
    --red:#f0645a;--redSoft:#341a19;--redInk:#ff9b93;
    --amb:#f0a23a;--ambSoft:#33260f;--ambInk:#f6bf6d;
    --grn:#3fcf8e;--grnSoft:#102a1d;--grnInk:#6fe0ac;
    --gry:#98a2b3;--gryS:#1b212b;
    --side:#0f1318;--sideAct:#1a2029;
    --sh1:0 1px 2px rgba(0,0,0,.4);--sh2:0 2px 8px rgba(0,0,0,.4);--sh3:0 12px 32px rgba(0,0,0,.55),0 2px 6px rgba(0,0,0,.4);
    --ch1:#5b8def;--ch2:#5d6b82;--ch3:#35c4bb;--ch4:#f0a23a;--ch5:#9c92f0;--ch6:#8794a8;
  }
}
/* scala tipografica: font shorthand (peso, corpo/interlinea, famiglia); le spaziature tra lettere sono nelle regole che li usano */
:root{
  --ff:'PortaleSans',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
  --t-kpi-xl:600 36px/40px var(--ff);--t-kpi:600 30px/36px var(--ff);--t-kpi-s:600 22px/28px var(--ff);
  --t-h1:600 24px/32px var(--ff);--t-h2:600 20px/28px var(--ff);--t-h3:600 15px/22px var(--ff);
  --t-body:400 14px/20px var(--ff);--t-body-m:500 14px/20px var(--ff);--t-small:400 13px/18px var(--ff);--t-micro:500 12px/16px var(--ff);
}
html[data-densita="compatta"]{--riga:6px}
*{box-sizing:border-box}
html{color-scheme:light dark}
html[data-tema="chiaro"]{color-scheme:light}
html[data-tema="scuro"]{color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--ink);font:400 var(--fs)/1.45 var(--ff);letter-spacing:0;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
h1,h2,h3,h4{margin:0;font-weight:600;letter-spacing:0}
a{color:var(--accInk);text-decoration:none}a:hover{text-decoration:underline}
/* "Vai al contenuto": fuori schermo finche' non riceve il fuoco; il contenuto principale si puo' focalizzare da codice senza anello */
.salta{position:fixed;left:12px;top:-60px;z-index:200;padding:10px 16px;border-radius:var(--r);background:var(--ink);color:var(--bg);font-weight:600;text-decoration:none}
.salta:focus,.salta:focus-visible{top:12px;outline:2px solid var(--acc);outline-offset:2px}
#vista:focus,#vista:focus-visible{outline:none}
.crumb[hidden]{display:none}
/* titolo o nome dentro una riga cliccabile (tabelle, elenchi): sembra testo, e' un pulsante o un link raggiungibile da tastiera */
.rl{display:block;max-width:100%;min-height:24px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;text-decoration:none;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rl:hover{text-decoration:underline}
button.rl.rl-in{display:inline-flex;align-items:center}
.dr-t{font-size:15px;font-weight:600;letter-spacing:0}.dr-t:focus,.dr-t:focus-visible{outline:none}
button,select,input,textarea{font:inherit;color:inherit;letter-spacing:inherit}
::selection{background:var(--accSoft)}
:focus-visible{outline:2px solid var(--acc);outline-offset:1px;border-radius:var(--r)}
svg.i{width:16px;height:16px;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;flex:none;vertical-align:-3px}
svg.i.s{width:14px;height:14px}svg.i.l{width:20px;height:20px}
::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:var(--line2);border-radius:8px;border:2px solid transparent;background-clip:content-box}::-webkit-scrollbar-thumb:hover{background:var(--mut);background-clip:content-box;border:2px solid transparent}
.mut{color:var(--mut)}.ink2{color:var(--ink2)}.nb{white-space:nowrap}.sp{flex:1}.num{font-variant-numeric:tabular-nums}
.cap{font:var(--t-micro);letter-spacing:.04em;text-transform:uppercase;color:var(--mut)}
.row{display:flex;align-items:center;gap:8px}.row.w{flex-wrap:wrap}.ds{list-style:none;margin:0}.ds li{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 13rem;gap:4px 16px;align-items:start;padding:8px 0;overflow-wrap:anywhere}.ds li+li{border-top:1px solid var(--line)}.ds .ln{display:flex;flex-direction:column;align-items:flex-end;white-space:nowrap}@media(max-width:700px){.ds li{grid-template-columns:minmax(0,1fr)}.ds .ln{align-items:flex-start}}.col{display:flex;flex-direction:column;gap:10px}
.n{text-align:right;font-variant-numeric:tabular-nums}.tc{text-align:center}.hid{display:none!important}

/* ---------- pulsanti, campi, interruttori */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 12px;background:var(--sup);border:1px solid var(--line2);border-radius:var(--r);box-shadow:var(--sh1);cursor:pointer;font-weight:500;color:var(--ink);white-space:nowrap;transition:background .12s,border-color .12s,box-shadow .12s,transform .06s}
.btn:hover:not(:disabled){background:var(--hov)}
.btn:active:not(:disabled){transform:translateY(.5px)}
.btn:disabled,.btn[aria-disabled=true]{opacity:.5;cursor:default}
.btn.pri{background:var(--acc);border-color:var(--acc);color:var(--onacc);box-shadow:0 1px 2px rgba(31,79,184,.3)}
.btn.pri:hover:not(:disabled){background:var(--acc2);border-color:var(--acc2)}
.btn.ghost{background:transparent;border-color:transparent;box-shadow:none;color:var(--ink2)}
.btn.ghost:hover:not(:disabled){background:var(--hov);color:var(--ink)}
.btn.sm{height:26px;padding:0 9px;font-size:12px}
.btn.ic{width:32px;padding:0}.btn.ic.sm{width:26px}
.btn.rosso{color:var(--redInk)}
select,input,textarea{background:var(--sup);border:1px solid var(--ctl);border-radius:var(--r);padding:0 10px;min-width:0;max-width:100%;height:32px;box-shadow:var(--sh1);transition:border-color .12s,box-shadow .12s}
input:hover,select:hover,textarea:hover{border-color:var(--ink2)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3px var(--accSoft)}
select{appearance:none;-webkit-appearance:none;padding-right:28px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%237b8597' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center;cursor:pointer}
textarea{width:100%;height:auto;min-height:84px;padding:8px 10px;resize:vertical;line-height:1.55}
input::placeholder,textarea::placeholder{color:var(--mut)}
input:disabled,select:disabled,textarea:disabled{background:var(--gryS);color:var(--mut);cursor:not-allowed;box-shadow:none}
input[type=checkbox],input[type=radio]{appearance:auto;height:auto;padding:0;box-shadow:none;accent-color:var(--acc);width:18px;height:18px;margin:0;cursor:pointer}
input[type=search]{padding-left:10px}
label.f{display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:500;color:var(--ink2)}
label.f>input,label.f>select,label.f>textarea{font-weight:400;color:var(--ink);font-size:var(--fs)}
label.ck{display:flex;align-items:center;gap:8px;color:var(--ink2);cursor:pointer}
.campi{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}.campi .l{grid-column:1/-1}
input.sw[type=checkbox]{appearance:none;-webkit-appearance:none;position:relative;width:40px;height:24px;flex:none;appearance:none;-webkit-appearance:none;background:var(--ctl);border:0;border-radius:24px;cursor:pointer;box-shadow:none;padding:0;transition:background .15s}
input.sw::after{content:"";position:absolute;top:2px;left:2px;width:20px;height:20px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}
input.sw:checked{background:var(--acc)}input.sw:checked::after{transform:translateX(16px)}
input.sw:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.piano-r{display:grid;grid-template-columns:minmax(120px,1.3fr) minmax(90px,1fr) minmax(90px,1fr) auto;gap:8px;align-items:center}
.piano-h{display:grid;grid-template-columns:minmax(120px,1.3fr) minmax(90px,1fr) minmax(90px,1fr) 62px;gap:8px}
.seg{display:inline-flex;background:var(--gryS);border-radius:8px;padding:2px;gap:2px}
.seg button{border:0;background:transparent;border-radius:6px;padding:4px 12px;cursor:pointer;color:var(--ink2);font-weight:500;display:inline-flex;align-items:center;gap:6px}
.seg button.on{background:var(--sup);color:var(--ink);box-shadow:var(--sh1)}

/* ---------- impianto: barra laterale, barra in alto, pagina */
#app{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh;transition:grid-template-columns .2s}
html[data-lato="stretto"] #app{grid-template-columns:64px minmax(0,1fr)}
#lato{background:var(--side);border-right:1px solid var(--line);position:sticky;top:0;height:100vh;overflow:auto;display:flex;flex-direction:column;padding:12px 10px;gap:2px;z-index:30}
.ws-sw{display:flex;align-items:center;gap:10px;width:100%;padding:6px;margin-bottom:10px;border:1px solid var(--line);border-radius:8px;background:var(--sup);box-shadow:var(--sh1);cursor:pointer;text-align:left}
.ws-sw:hover{background:var(--hov)}
.ws-sw .lg{width:28px;height:28px;border-radius:7px;background:var(--acc);color:var(--onacc);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;flex:none}
.ws-sw .tx{min-width:0;flex:1;line-height:1.25}.ws-sw .tx b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ws-sw .tx span{font-size:11.5px;color:var(--mut)}
.nav-sec{padding:14px 10px 4px}
.nav-i{display:flex;align-items:center;gap:10px;width:100%;height:32px;padding:0 10px;border:0;background:transparent;border-radius:var(--r);cursor:pointer;color:var(--ink2);font-weight:500;text-align:left;transition:background .1s,color .1s}
.nav-i:hover{background:var(--hov);color:var(--ink)}
.nav-i.on{background:var(--sideAct);color:var(--ink)}
.nav-i.on svg.i{color:var(--acc)}
.nav-i .bd{margin-left:auto;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--acc);color:var(--onacc);font-size:11px;font-weight:600;line-height:18px;text-align:center;font-variant-numeric:tabular-nums}
.nav-i .bd.r{background:var(--red);color:#fff}
.nav-i.sub{padding-left:38px;font-weight:400;height:28px}
.nav-i.sub.on{font-weight:600}
.user-card{margin-top:auto;display:flex;align-items:center;gap:10px;padding:8px;border-radius:8px;cursor:pointer;border:0;background:transparent;width:100%;text-align:left}
.user-card:hover{background:var(--hov)}
.user-card .tx{min-width:0;flex:1;line-height:1.25}.user-card .tx b{display:block;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.user-card .tx span{font-size:11.5px;color:var(--mut)}
html[data-lato="stretto"] .tx,html[data-lato="stretto"] .nav-i .bd,html[data-lato="stretto"] .nav-i.sub,html[data-lato="stretto"] .ws-sw svg,html[data-lato="stretto"] .user-card svg{display:none}
html[data-lato="stretto"] .nav-sec{height:1px;padding:0;margin:8px 10px;background:var(--line);font-size:0;overflow:hidden}html[data-lato="stretto"] .ws-sw+.nav-sec{display:none}
html[data-lato="stretto"] .nav-i{justify-content:center;padding:0}html[data-lato="stretto"] .nav-i span.t{display:none}
#corpo{min-width:0;display:flex;flex-direction:column;min-height:100vh}
#barra{position:sticky;top:0;z-index:25;background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:saturate(1.4) blur(8px);-webkit-backdrop-filter:saturate(1.4) blur(8px);border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px;padding:0 24px;height:52px}
.crumb{display:flex;align-items:center;gap:6px;color:var(--mut);font-weight:500}.crumb b{color:var(--ink);font-weight:600}
.cmd{display:flex;align-items:center;gap:8px;height:32px;width:min(340px,34vw);padding:0 10px;border:1px solid var(--line2);border-radius:var(--r);background:var(--sup);box-shadow:var(--sh1);color:var(--mut);cursor:pointer;transition:border-color .12s}
.cmd:hover{border-color:var(--mut)}.cmd .sp{text-align:left}
kbd{font:var(--t-micro);line-height:1;color:var(--mut);border:1px solid var(--line2);border-bottom-width:2px;border-radius:4px;padding:2px 5px;background:var(--sup2)}
#vista{flex:1;min-width:0}
.pg{padding:24px 28px 40px;max-width:1520px;margin:0 auto;width:100%}
.pg-h{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:20px}
.pg-h h1{font:var(--t-h1);letter-spacing:-.01em}.pg-h .sub{color:var(--mut);margin-top:3px}
.pg-h .azioni{display:flex;gap:8px;align-items:center;margin-left:auto}
.tabs{display:flex;gap:4px;border-bottom:1px solid var(--line);margin:-6px 0 20px;overflow-x:auto}
.tabs button{background:transparent;border:0;border-bottom:2px solid transparent;margin-bottom:-1px;padding:8px 12px;cursor:pointer;color:var(--ink2);font-weight:500;white-space:nowrap;transition:color .12s}
.tabs button:hover{color:var(--ink)}.tabs button.on{color:var(--ink);border-bottom-color:var(--acc)}

/* ---------- card, KPI, grafici */
.card{background:var(--sup);border:1px solid var(--line);border-radius:var(--rc);box-shadow:var(--sh1)}
.card>.h{display:flex;align-items:center;gap:8px;padding:14px 16px 0;font-weight:600}
.card>.h .mut{font-weight:400}.card>.h a{font-weight:500;font-size:12px}
.card>.b{padding:14px 16px 16px}
.card.sp0>.b{padding:0}.card.sp0>.h{padding-bottom:12px;border-bottom:1px solid var(--line)}
.grid{display:grid;gap:16px}.g2{grid-template-columns:repeat(auto-fit,minmax(380px,1fr))}.g3{grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}
.g-oggi{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)}
.kpis{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));margin-bottom:16px}
.kpi{background:var(--sup);border:1px solid var(--line);border-radius:var(--rc);box-shadow:var(--sh1);padding:14px 16px 12px;text-align:left;font:inherit;color:inherit;display:block;width:100%;transition:border-color .12s,box-shadow .12s,transform .12s}
button.kpi{cursor:pointer}button.kpi:hover{border-color:var(--line2);box-shadow:var(--sh2);transform:translateY(-1px)}
.kpi .k{display:flex;align-items:center;gap:8px;color:var(--ink2);font-weight:500}
.kpi .k .ib{width:26px;height:26px;border-radius:7px;display:flex;align-items:center;justify-content:center;background:var(--gryS);color:var(--ink2)}
.kpi .k .ib.acc{background:var(--accSoft);color:var(--acc)}.kpi .k .ib.red{background:var(--redSoft);color:var(--red)}.kpi .k .ib.amb{background:var(--ambSoft);color:var(--amb)}.kpi .k .ib.grn{background:var(--grnSoft);color:var(--grn)}
.kpi .v{font:var(--t-kpi);margin:10px 0 2px;font-variant-numeric:tabular-nums}
.kpi .v.red{color:var(--red)}.kpi .v.zero{color:var(--mut)}
.kpi .d{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--mut)}
.dl{display:inline-flex;align-items:center;gap:3px;font-weight:600;border-radius:5px;padding:1px 6px;background:var(--gryS);color:var(--ink2)}
.dl.su{background:var(--grnSoft);color:var(--grnInk)}.dl.giu{background:var(--redSoft);color:var(--redInk)}
.kpi .spk{height:34px;margin-top:6px}
.kpi svg.spk{width:100%;height:34px;display:block;overflow:visible}
svg.ch{width:100%;height:auto;display:block;overflow:visible}
.chw{width:100%}
svg.ch .l{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
svg.ch .gr{stroke:var(--line)}svg.ch text{fill:var(--mut);font-size:12px;font-family:inherit}
svg.ch .s0{stop-color:var(--ch1)}
svg.ch .bar1{fill:var(--ch1)}svg.ch .bar2{fill:var(--ch2)}
.ch1{stroke:var(--ch1)}.ch2{stroke:var(--ch2)}.ch6{stroke:var(--ch6)}
svg.ch .l.tratt{stroke-dasharray:5 5}
svg.ch .pt{fill:var(--sup);stroke:var(--ch1);stroke-width:2}svg.ch .pf{fill:var(--ch1)}
svg.ch .l.ch6{stroke-width:1.5}
.leg{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--ink2);margin-bottom:8px}.leg i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;vertical-align:0}
.leg i.a{background:var(--ch1)}.leg i.b{background:var(--ch2)}.leg i.c{background:var(--ch6)}
.leg i.t{width:14px;height:0;background:none;border-top:2px dashed var(--ch1);border-radius:0;vertical-align:3px}
.hb{display:grid;grid-template-columns:minmax(80px,34%) 1fr 44px;gap:10px;align-items:center;margin:7px 0}
.hb .b{height:6px;background:var(--gryS);border-radius:4px;overflow:hidden}.hb .b i{display:block;height:100%;background:var(--acc);border-radius:4px;transform-origin:left}
.donut{display:flex;align-items:center;gap:20px;flex-wrap:wrap}
.donut svg{width:130px;height:130px;flex:none}
.donut .c0{stroke:var(--ch1)}.donut .c1{stroke:var(--ch3)}.donut .c2{stroke:var(--ch4)}.donut .c3{stroke:var(--ch2)}.donut .c4{stroke:var(--ch5)}.donut .c5{stroke:var(--ch6)}
.donut .t{fill:var(--ink);font-size:22px;font-weight:600;font-family:inherit}.donut .u{fill:var(--mut);font-size:12px;font-family:inherit}
.lg-l{display:flex;flex-direction:column;gap:6px;min-width:130px;flex:1}.lg-l div{display:flex;align-items:center;gap:8px;color:var(--ink2)}.lg-l i{width:8px;height:8px;border-radius:2px;flex:none}.lg-l b{margin-left:auto;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}
.lg-l .c0 i{background:var(--ch1)}.lg-l .c1 i{background:var(--ch3)}.lg-l .c2 i{background:var(--ch4)}.lg-l .c3 i{background:var(--ch2)}.lg-l .c4 i{background:var(--ch5)}.lg-l .c5 i{background:var(--ch6)}

/* ---------- tabelle, elenchi, etichette */
table.tbl{width:100%;border-collapse:collapse}
.tbl th{position:sticky;top:0;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--mut);text-align:left;padding:9px 14px;border-bottom:1px solid var(--line);background:var(--sup2);white-space:nowrap}
.tbl th.o{cursor:pointer}.tbl th.o:hover{color:var(--ink)}
.tbl th .es-ord{text-transform:inherit}
.tbl td a,.es-tbl td a,.kd a,.li a,.kv a{display:inline-flex;align-items:center;min-height:24px}
.tbl td a.rl{display:block}
.tbl td{padding:var(--riga) 14px;border-bottom:1px solid var(--line);vertical-align:middle}
.tbl tr:last-child td{border-bottom:0}
.tbl tr.cl{cursor:pointer;transition:background .1s}.tbl tr.cl:hover td{background:var(--hov)}
.tbl tr.ann td{color:var(--mut);text-decoration:line-through}
.cm{display:flex;align-items:center;gap:10px;min-width:0}.cm b{font-weight:600;display:block}.cm span.s{display:block;color:var(--mut);font-size:12px}
.scroll{overflow-x:auto}
.tag{display:inline-flex;align-items:center;gap:5px;border-radius:5px;padding:1px 7px;font-size:12px;font-weight:500;background:var(--gryS);color:var(--ink2);white-space:nowrap;margin-right:4px;line-height:1.6}
.tag.blu{background:var(--accSoft);color:var(--accInk)}.tag.rosso{background:var(--redSoft);color:var(--redInk)}.tag.ambra{background:var(--ambSoft);color:var(--ambInk)}.tag.verde{background:var(--grnSoft);color:var(--grnInk)}
.dot{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}.dot::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--gry);flex:none}
.dot.blu::before{background:var(--acc)}.dot.ambra::before{background:var(--amb)}.dot.verde::before{background:var(--grn)}.dot.rosso::before{background:var(--red)}
.pr{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--ink2);white-space:nowrap}
.pr svg{width:14px;height:14px}.pr .a{fill:var(--line2)}.pr.urgente{color:var(--redInk)}.pr.urgente .o{fill:var(--red)}.pr.alta .o{fill:var(--amb)}.pr.normale .o{fill:var(--gry)}.pr.bassa .o{fill:var(--mut)}
.av{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;font-size:12px;font-weight:600;flex:none;letter-spacing:0;background:var(--gryS);color:var(--ink2)}
.av.vuoto{background:transparent;border:1px dashed var(--line2);color:var(--mut)}
.av.g{width:32px;height:32px;font-size:12px}.av.xl{width:48px;height:48px;font-size:17px}.av.sq{border-radius:8px}
.av.c0{background:#e0ebff;color:#1f4fb8}.av.c1{background:#d9f5ee;color:#0a7a5c}.av.c2{background:#fdecd2;color:#8f4d04}.av.c3{background:#ece5fd;color:#5b3cc4}.av.c4{background:#fde2ea;color:#b3204f}.av.c5{background:#e2f1fb;color:#0c6a99}.av.c6{background:#eef0d0;color:#6a6f0a}.av.c7{background:#f0e5df;color:#8a4a2b}
html[data-tema="scuro"] .av.c0,html[data-tema="auto"] .av.c0{background:#1a2c4f;color:#9dbcf8}
@media (prefers-color-scheme:dark){html[data-tema="auto"] .av.c0{background:#1a2c4f;color:#9dbcf8}html[data-tema="auto"] .av.c1{background:#10352b;color:#6fe0ac}html[data-tema="auto"] .av.c2{background:#3a2a10;color:#f6bf6d}html[data-tema="auto"] .av.c3{background:#2a2250;color:#bcaaff}html[data-tema="auto"] .av.c4{background:#3d1a28;color:#ff9db9}html[data-tema="auto"] .av.c5{background:#10303f;color:#7fd0f5}html[data-tema="auto"] .av.c6{background:#2e3010;color:#d3d870}html[data-tema="auto"] .av.c7{background:#38281f;color:#e0aa8c}}
html[data-tema="scuro"] .av.c1{background:#10352b;color:#6fe0ac}html[data-tema="scuro"] .av.c2{background:#3a2a10;color:#f6bf6d}html[data-tema="scuro"] .av.c3{background:#2a2250;color:#bcaaff}html[data-tema="scuro"] .av.c4{background:#3d1a28;color:#ff9db9}html[data-tema="scuro"] .av.c5{background:#10303f;color:#7fd0f5}html[data-tema="scuro"] .av.c6{background:#2e3010;color:#d3d870}html[data-tema="scuro"] .av.c7{background:#38281f;color:#e0aa8c}
html[data-tema="scuro"] .av.c0{background:#1a2c4f;color:#9dbcf8}
.empty{display:flex;flex-direction:column;align-items:center;text-align:center;gap:6px;padding:40px 20px;color:var(--mut)}
.empty .ill{width:44px;height:44px;border-radius:12px;background:var(--gryS);color:var(--mut);display:flex;align-items:center;justify-content:center;margin-bottom:6px}
.empty b{color:var(--ink);font-weight:600;font-size:var(--fs2)}.empty p{margin:0;max-width:380px}
.err{background:var(--redSoft);border:1px solid var(--red);color:var(--redInk);border-radius:var(--rc);padding:12px 14px;margin:20px 28px;display:flex;align-items:center;gap:10px}
.campi>div.f{display:flex;flex-direction:column;gap:5px;min-width:0}.campi>div.f>label{font-size:13px;font-weight:500;color:var(--ink2)}.campi>div.f>input,.campi>div.f>select{font-weight:400;color:var(--ink);font-size:var(--fs)}.campi>div.f>.mut{font-size:12px}
.crm-err{margin:10px 0 0;min-height:1.4em;color:var(--redInk);font-weight:500}.crm-err:empty{min-height:0;margin:0}
[aria-invalid="true"]{border-color:var(--red)!important}
.crm-ref .row{gap:2px;flex:none}
.tag.imp-pill{font:var(--t-body-m)}.imp-nota{font:var(--t-body);color:var(--mut);overflow-wrap:anywhere}
.fermo{margin:0;padding:10px 16px;font:var(--t-body-m);background:var(--redSoft);color:var(--redInk);border-bottom:1px solid var(--redInk)}
.fermo[hidden]{display:none}
.btn.imp-info{flex:none;width:28px;height:28px;padding:0;justify-content:center}.imp-i{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border:1.5px solid currentColor;border-radius:999px;font:600 12px/1 var(--ff)}
.imp-av>summary{cursor:pointer;padding:12px 2px;font-weight:600}.imp-av>div{margin-top:4px}
.imp-guida p,.imp-guida ul{margin:0}.imp-guida code{overflow-wrap:anywhere}
.imp-err{display:flex;gap:8px;align-items:flex-start;font:var(--t-body);color:var(--redInk);overflow-wrap:anywhere}.imp-err .i{flex:none;margin-top:2px}
.li{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);cursor:pointer;transition:background .1s}
.li:last-child{border-bottom:0}.li:hover{background:var(--hov)}
.li .tt{min-width:0;flex:1}.li .tt b{display:block;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.li .tt span{color:var(--mut);font-size:12px}
.fbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)}
.fbar input[type=search]{min-width:300px}
.sp>input[type=search],.sp>input[type=text]{width:100%}
.fchip{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px dashed var(--line2);border-radius:14px;background:transparent;color:var(--ink2);cursor:pointer;font-weight:500;font-size:12.5px;transition:background .1s,border-color .1s}
.fchip:hover{background:var(--hov);border-color:var(--mut)}
.fchip.on{border-style:solid;border-color:var(--acc);background:var(--accSoft);color:var(--accInk)}
.fchip .vv{font-weight:600}
.tot{display:flex;gap:24px;flex-wrap:wrap;padding:10px 16px;border-bottom:1px solid var(--line);color:var(--mut);background:var(--sup2)}.tot b{color:var(--ink);font-weight:600}
.more{display:flex;justify-content:center;padding:12px}
.pop{position:fixed;z-index:70;min-width:210px;max-width:340px;max-height:min(420px,70vh);overflow:auto;background:var(--sup);border:1px solid var(--line2);border-radius:var(--rc);box-shadow:var(--sh3);padding:5px;animation:pop-in .12s ease-out}
.pop .h{padding:8px 10px 4px}
.pop-i{display:flex;align-items:center;gap:10px;width:100%;padding:7px 10px;border:0;background:transparent;border-radius:6px;cursor:pointer;text-align:left;color:var(--ink)}
.pop-i:hover,.pop-i.hv{background:var(--hov)}.pop-i.on{font-weight:600}.pop-i .ck{margin-left:auto;color:var(--acc)}.pop-i .hint{margin-left:auto;color:var(--mut);font-size:12px}
.pop hr{border:0;border-top:1px solid var(--line);margin:5px -5px}

/* ---------- Oggi: griglia fissa a 12 colonne senza scorrimento su desktop (#52) e guscio comune dei widget (#53).
   Righe in "fr" con i valori di progetto: a 1280x800 sono 40 / 120 / 300 / 220 px (gap 12, totale 716), a 1440x900 40 / 132 / 344 / 244 (gap 16, totale 808); su schermi diversi scalano in proporzione. */
.oggi-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:40px minmax(0,120fr) minmax(0,300fr) minmax(0,220fr);gap:12px;height:calc(100vh - 52px);padding:16px 24px;max-width:1520px;margin:0 auto;width:100%}
.oggi-grid [hidden]{display:none!important}
.g-h{grid-column:1/-1}.g-t{grid-column:span 3}.sx .g-t{grid-column:span 6}
.g-fat{grid-column:span 8}.g-cd{grid-column:span 4}.sx .g-cd,.g-and{grid-column:span 6}.g-r{grid-column:span 4}
#vista.vista-in:has(.oggi-grid){animation-name:sfuma}
@media (min-width:1440px) and (min-height:860px){.oggi-grid{grid-template-rows:40px minmax(0,132fr) minmax(0,344fr) minmax(0,244fr);gap:16px;padding:20px 24px}}
@media (max-width:1179px),(max-height:719px){
  .oggi-grid{grid-template-columns:repeat(6,minmax(0,1fr));grid-template-rows:none;grid-auto-rows:auto;height:auto;min-height:0;padding:16px 24px 24px}
  .g-t,.sx .g-t{grid-column:span 3;height:120px}.g-fat,.g-cd,.sx .g-cd,.g-and{grid-column:span 6;height:320px}.g-r{grid-column:span 3;height:240px}.g-r:last-child{grid-column:span 6}
}
@media (max-height:779px){.tl-mv{max-height:30px}}

/* guscio */
.wg,.tl{background:var(--sup);border:1px solid var(--line);border-radius:var(--rc);box-shadow:var(--sh1);min-width:0;min-height:0;transition:border-color .12s,box-shadow .12s,background .12s}
.wg{display:flex;flex-direction:column;overflow:hidden}
.wg:hover,.tl:hover{border-color:var(--line2)}
.wg:focus-within{border-color:var(--acc);box-shadow:0 0 0 1px var(--acc)}
.wg-h{display:flex;align-items:center;gap:8px;height:44px;padding:12px 16px 0;flex:none}
.wg-t{font:var(--t-h3);white-space:nowrap}
.wg-s{color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.s13{font:var(--t-small)}
.btn.wg-btn{width:28px;height:28px;flex:none}
.wg-b{flex:1;min-height:0;overflow:hidden;padding:8px 16px 14px;display:flex;flex-direction:column}
.wg-fill{flex:1;min-height:0;overflow:hidden}
.wg-err{display:flex;align-items:center;gap:8px;margin:auto 0;padding:10px 12px;background:var(--redSoft);color:var(--redInk);border-radius:var(--r)}
.wg-ri{border:0;background:none;padding:0;color:var(--redInk);font-weight:600;text-decoration:underline;cursor:pointer}
.wg .empty{padding:8px;flex:1;justify-content:center}.wg .empty .ill{width:32px;height:32px;margin-bottom:2px}
.wg .leg{margin:0;flex-wrap:nowrap}.wg .lgb{height:26px;padding:0 6px;font-size:14px}
.seg.sm{height:28px;align-items:center}.seg.sm button{height:24px;padding:0 10px}
.seg-w{display:inline-flex}

/* intestazione della pagina */
.oggi-h{display:flex;align-items:center;gap:12px;min-width:0}
.oggi-h h1{font:var(--t-h1);letter-spacing:-.01em;white-space:nowrap}
.oggi-d{font:var(--t-small);color:var(--ink2);white-space:nowrap}
.ag{display:inline-flex;align-items:center;height:28px;padding:0 8px;border:0;border-radius:var(--r);background:none;color:var(--ink2);font:var(--t-small);cursor:pointer;white-space:nowrap}
.ag:hover,.ag:focus-visible{background:var(--hov)}
.ag-p{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--grn);margin-right:8px;vertical-align:1px}
.ag.vecchi{color:var(--ambInk)}.ag.vecchi .ag-p{background:var(--amb)}
/* aggiornamento automatico (P8): banner nella testata (non sposta la griglia), popover dei dati, niente animazioni CSS (durata zero) sui soli nodi ricostruiti in silenzio, solo durante l'inserimento */
.ag-bw{display:inline-flex;min-width:0}.ag-bw:empty{display:none}
.ag-ban{display:inline-flex;align-items:center;gap:8px;height:28px;min-width:0;padding:0 4px 0 10px;border-radius:var(--r);background:var(--ambSoft);color:var(--ambInk);font:var(--t-small);white-space:nowrap}
.ag-ban.rosso{background:var(--redSoft);color:var(--redInk)}.ag-ban .i{flex:none}
.ag-bt{overflow:hidden;text-overflow:ellipsis;min-width:0}
.ag-bb{flex:none;height:24px;padding:0 8px;border:0;border-radius:4px;background:transparent;color:inherit;font-weight:600;text-decoration:underline;cursor:pointer}
.ag-bb:hover,.ag-bb:focus-visible{background:color-mix(in srgb,currentColor 14%,transparent)}
.ag-pop{width:320px}.ag-pc{padding:6px 8px 8px;display:flex;flex-direction:column;gap:4px}
.ag-r{display:flex;justify-content:space-between;gap:12px;padding:3px 0}.ag-r .ag-v{color:var(--ink2)}
.ag-n{color:var(--mut);margin:0 0 4px}.ag-e{display:flex;align-items:center;gap:6px;color:var(--redInk);padding-bottom:2px}
.ag-sy{display:flex;flex-direction:column}
.ag-go{align-self:flex-start;gap:8px}.ag-go kbd{margin-left:4px}
.sil,.sil *{animation-duration:0s!important;animation-delay:0s!important}
@media (prefers-reduced-motion:no-preference){.ag.agg .ag-p{animation:ag-pulsa 1s ease-in-out infinite}}
@keyframes ag-pulsa{50%{opacity:.25}}

/* riga A: riquadri "da risolvere" */
.tl{position:relative;display:flex}
.tl-b{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0;min-height:0;padding:8px 14px 2px;border:0;border-radius:inherit;background:transparent;color:inherit;text-align:left;cursor:pointer;overflow:hidden}
.tl-b:focus-visible{outline-offset:-3px}
.tl-c{display:flex;align-items:center;gap:8px;height:16px;flex:none}
.tl-n{display:flex;align-items:baseline;gap:8px;flex:none;min-width:0}
.tl-v{font:var(--t-kpi);font-variant-numeric:tabular-nums;color:var(--ink)}.tl-v.red{color:var(--redInk)}.tl-v.amb{color:var(--ambInk)}
.tl-d{font:var(--t-body);color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.tl-d.red{color:var(--redInk)}.tl-d.amb{color:var(--ambInk)}
.tl-mv{display:flex;flex-direction:column;flex:none;min-height:0;overflow:hidden;padding:0 14px 6px;font:var(--t-body);color:var(--ink2)}
.tl-mb{display:block;max-width:100%;height:24px;flex:none;padding:0;border:0;border-radius:4px;background:none;color:var(--ink2);font:var(--t-body);text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer}
.tl-mb:hover{color:var(--ink);text-decoration:underline}.tl-mb[aria-pressed="true"]{color:var(--accInk);text-decoration:underline}
.tl-mb b{font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}.tl-mb[aria-pressed="true"] b{color:var(--accInk)}.tl-plus{color:var(--mut)}
.tl-ok{display:flex;align-items:center;gap:6px;color:var(--grnInk);font:var(--t-body)}.tl-ok svg.i{color:var(--grn)}
.tl.on{border-color:var(--acc);background:var(--sel);box-shadow:0 0 0 1px var(--acc)}
.tl:focus-within{border-color:var(--acc)}
.tl-go{position:absolute;top:6px;right:6px;opacity:0;transition:opacity .12s}
.tl:hover .tl-go,.tl:focus-within .tl-go{opacity:1}

/* riga B: fatturato e coda */
.fat-k{display:flex;align-items:baseline;gap:10px;flex:none;height:44px}
.fat-v{font:var(--t-kpi-xl);font-variant-numeric:tabular-nums}
.g-cd .wg-b{padding:0 8px}
.cd-l{flex:1;min-height:0;overflow:hidden;display:flex;flex-direction:column}
.cd-n{margin-left:8px;color:var(--mut);font-weight:500;font-variant-numeric:tabular-nums}
.cd-chip-w{display:flex;min-width:0;flex:0 1 auto}
/* con il filtro attivo il chip prende il posto di "Espandi" (che resta nel menu): l'intestazione della coda e' stretta */
.g-cd.filtrata .wg-h .wg-esp{display:none}
.cd-chip{display:inline-flex;align-items:center;gap:4px;max-width:150px;height:26px;padding:0 6px 0 10px;border:1px solid transparent;border-radius:13px;background:var(--accSoft);color:var(--accInk);font:var(--t-body);cursor:pointer;min-width:0}
.cd-chip:hover{border-color:var(--acc)}.cd-chip-t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cd-chip svg.i{flex:none}
.cd-r{--rb:transparent;position:relative;display:flex;align-items:center;gap:8px;height:var(--rcd,44px);flex:none;padding:0 8px;border-radius:var(--r);background:var(--rb);outline:none}
.cd-r:hover,.cd-r:focus-within{--rb:var(--hov)}.cd-r.sel{--rb:var(--sel);box-shadow:inset 0 0 0 2px var(--acc)}
.cd-r:focus-visible{box-shadow:inset 0 0 0 2px var(--acc)}
.cd-gc{display:flex;align-items:center;flex:none}.cd-gm{flex:1;min-width:0;height:100%}.cd-gc+.cd-gm{margin-left:2px}
.cd-m{display:flex;align-items:center;gap:10px;flex:1;min-width:0;height:100%;padding:0;border:0;background:none;color:inherit;text-align:left;cursor:pointer}
.cd-m:focus-visible{outline:none}
div.cd-m{cursor:default}
.cd-i{display:flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:var(--r);background:var(--gryS);color:var(--ink2)}
.cd-i.g0{background:var(--redSoft);color:var(--redInk)}.cd-i.g1{background:var(--ambSoft);color:var(--ambInk)}.cd-i.g2{background:var(--accSoft);color:var(--accInk)}
.cd-t{display:flex;flex-direction:column;flex:1;min-width:0}
.cd-t b{display:block;font:var(--t-body-m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cd-s{display:flex;align-items:center;min-width:0;font:var(--t-body);color:var(--mut);white-space:nowrap}
.cd-c{min-width:0;overflow:hidden;text-overflow:ellipsis}
.cd-s .sep{margin:0 5px;flex:none}.cd-s .bz{margin-right:0}.cd-d{flex:none}.cd-d.rosso{color:var(--redInk)}.cd-d.ambra{color:var(--ambInk)}
.cd-ck{display:flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--r);background:var(--gryS);color:var(--ink2);cursor:pointer}
.cd-ck.g0{background:var(--redSoft)}.cd-ck.g1{background:var(--ambSoft)}.cd-ck.g2{background:var(--accSoft)}
.cd-bx{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border:1.5px solid var(--mut);border-radius:5px;background:var(--sup);color:transparent;transition:background .12s,border-color .12s}
.cd-bx svg.i{width:12px;height:12px;stroke-width:3}
.cd-ck:hover .cd-bx{border-color:var(--acc)}.cd-ck[aria-checked="true"] .cd-bx{background:var(--acc);border-color:var(--acc);color:var(--onacc)}
/* azioni sulla riga: a destra, visibili in hover, con il fuoco o sulla riga selezionata (sempre sui dispositivi senza hover). Lo spazio e' riservato (--az-w, misurato
   da oggi.ts): si restringe il titolo, mai la scadenza. visibility e non solo opacity: nascoste non sono ne' leggibili ne' raggiungibili. */
.cd-az{position:absolute;right:6px;top:50%;display:flex;align-items:center;gap:4px;transform:translateY(-50%);visibility:hidden;opacity:0;transition:opacity .12s,visibility 0s .12s}
.cd-r:hover .cd-az,.cd-r:focus-within .cd-az,.cd-r.sel .cd-az{visibility:visible;opacity:1;transition-delay:0s}
.cd-r:hover .cd-gm,.cd-r:focus-within .cd-gm,.cd-r.sel .cd-gm{padding-right:var(--az-w,0px)}
@media (hover:none){.cd-az{visibility:visible;opacity:1}.cd-gm{padding-right:var(--az-w,0px)}}
.cd-az .btn.cd-pri{height:28px;padding:0 10px;font:var(--t-body-m)}
.cd-az .btn.ic.sm{width:32px;height:32px}
.cd-r.esce{pointer-events:none}
.cd-pop{padding:10px 12px;max-width:300px}.cd-pop b{display:block;font:var(--t-body-m);margin-bottom:4px}.cd-pop p{margin:0;font:var(--t-body);color:var(--ink2)}
.cd-f{display:flex;align-items:center;height:32px;flex:none;padding:0 8px;border-top:1px solid var(--line)}
.cd-all{min-height:24px;padding:0;border:0;background:none;color:var(--accInk);font:var(--t-body-m);cursor:pointer}.cd-all:hover{text-decoration:underline}
.cd-ok{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;flex:1;color:var(--mut);text-align:center}
.cd-ok svg.i{color:var(--grn);width:24px;height:24px}.cd-ok b{color:var(--ink);font:var(--t-body-m)}

/* riga C: ticket, ticket per stato, clienti e attività */
.mk-g{flex:1;min-height:0;display:grid;grid-template-columns:repeat(3,auto);justify-content:space-between;gap:12px;align-content:center}
.mk-l{font:var(--t-body);color:var(--mut)}
.mk-v{display:block;white-space:nowrap;font:var(--t-kpi);font-variant-numeric:tabular-nums}
.mk-d{height:20px}
.sla-s{margin-top:auto;padding-top:12px;border-top:1px solid var(--line)}
.sla-g{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.sla-b{display:flex;flex-direction:column;gap:4px;min-width:0}
.sla-r{display:flex;justify-content:space-between;gap:8px;white-space:nowrap}.sla-r span{color:var(--ink2);overflow:hidden;text-overflow:ellipsis}.sla-r b{font-weight:600;font-variant-numeric:tabular-nums}
.sla-t{height:6px;background:var(--gryS);border-radius:3px;overflow:hidden}
.sla-t i{display:block;height:100%;background:var(--grn);border-radius:3px;transform-origin:left}.sla-t i.amb{background:var(--amb)}.sla-t i.red{background:var(--red)}
.wg .donut{flex-wrap:nowrap;gap:16px;flex:1;min-height:0}
.wg .donut svg{width:112px;height:112px}
.wg .donut .u{font:var(--t-small)}
.wg .lg-l{min-width:0;gap:4px}.wg .lg-l div{white-space:nowrap}
.cl-k{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:center}.cl-k .mut{font:var(--t-body)}
.cl-big{font:var(--t-kpi);font-variant-numeric:tabular-nums}
.cl-r{display:flex;align-items:center;gap:8px;width:100%;height:28px;flex:none;padding:0;border:0;border-top:1px solid var(--line);background:none;color:var(--ink2);text-align:left;cursor:pointer}
.cl-r:hover{color:var(--ink)}.cl-r b{margin-left:auto;font-weight:600;color:var(--ink)}
.rip{display:flex;height:6px;border-radius:3px;overflow:hidden;gap:2px;background:var(--gryS);margin-bottom:8px}
.rip i{display:block;height:100%;min-width:3px;background:var(--gry)}
.tbl.cmp{table-layout:auto}
.tbl.cmp th{padding:0 0 4px;background:transparent;position:static;font:var(--t-body-m);text-transform:none;letter-spacing:0;color:var(--mut)}
.tbl.cmp td{padding:1px 8px 1px 0;height:22px}.tbl.cmp th:last-child,.tbl.cmp td:last-child{padding-right:0}
.tbl.cmp td b.nm{display:inline-block;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom;font-weight:500}
.tbl.cmp td.n{white-space:nowrap}
/* pallini delle attività: otto tonalità sobrie, scelte dal nome */
.bz{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;flex:none;vertical-align:1px;background:var(--gry)}
.rip i.bz{width:auto;height:100%;border-radius:0;margin:0}
.bz.bzs{background:none;border-radius:0}
.bz.c0{background:var(--bz0)}.bz.c1{background:var(--bz1)}.bz.c2{background:var(--bz2)}.bz.c3{background:var(--bz3)}.bz.c4{background:var(--bz4)}.bz.c5{background:var(--bz5)}.bz.c6{background:var(--bz6)}.bz.c7{background:var(--bz7)}
:root,html[data-tema="chiaro"]{--bz0:#5577c9;--bz1:#3a9a90;--bz2:#b98a35;--bz3:#7f6cc4;--bz4:#c0668a;--bz5:#4592c0;--bz6:#8f9a38;--bz7:#a8735a}
html[data-tema="scuro"]{--bz0:#7a9ce0;--bz1:#4cc0b4;--bz2:#d9a850;--bz3:#a08ee6;--bz4:#e08aab;--bz5:#6bb5e0;--bz6:#b4c053;--bz7:#cc9378}
@media (prefers-color-scheme:dark){html[data-tema="auto"]{--bz0:#7a9ce0;--bz1:#4cc0b4;--bz2:#d9a850;--bz3:#a08ee6;--bz4:#e08aab;--bz5:#6bb5e0;--bz6:#b4c053;--bz7:#cc9378}}
@media (min-width:1440px) and (min-height:860px){.wg .donut svg{width:128px;height:128px}}

/* caricamento: stessa griglia, stesse altezze */
.wg.sk{padding:14px 16px;gap:12px}.sk-t{height:14px;width:36%;flex:none}.sk-b{flex:1;border-radius:var(--r)}.sk-h{height:28px;width:100%;border-radius:var(--r)}

/* ---------- Ticket: viste | elenco | area di lavoro */
.tk{display:grid;grid-template-columns:minmax(330px,410px) minmax(0,1fr);height:calc(100vh - 53px)}
.vsel{height:34px;font-size:14px;padding:0 10px 0 8px;border-color:transparent;box-shadow:none;background:transparent}.vsel:hover{background:var(--hov)!important}.vsel b{font-weight:600}
.vsel .nn{background:var(--gryS);border-radius:10px;padding:0 7px;font-size:12px;color:var(--mut);font-weight:600}
.tk>div{min-height:0;overflow:auto}
.vw{border-right:1px solid var(--line);background:var(--sup2);padding:14px 10px}
.vw .cap{padding:12px 10px 5px}
.vw .v{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:transparent;border:0;border-radius:var(--r);padding:0 10px;height:30px;cursor:pointer;color:var(--ink2);font-weight:500;transition:background .1s}
.vw .v:hover{background:var(--hov)}.vw .v.on{background:var(--sup);box-shadow:var(--sh1);color:var(--ink);font-weight:600}
.vw .v svg.i{color:var(--mut)}.vw .v.on svg.i{color:var(--acc)}
.vw .v .c{margin-left:auto;color:var(--mut);font-weight:500;font-variant-numeric:tabular-nums}
.vw .v.rosso .c{color:var(--red);font-weight:700}.vw .v.ambra .c{color:var(--ambInk);font-weight:700}
.elc{border-right:1px solid var(--line);background:var(--sup);display:flex;flex-direction:column}
.elc .top{position:sticky;top:0;background:var(--sup);z-index:3;border-bottom:1px solid var(--line);padding:12px;display:flex;flex-direction:column;gap:10px}
.elc .top .row input[type=search]{flex:1}
.bulk{background:var(--accSoft);padding:8px 12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line);animation:scende .16s ease-out}
.tr{display:flex;gap:10px;padding:var(--riga) 12px;border-bottom:1px solid var(--line);border-left:3px solid transparent;cursor:pointer;align-items:flex-start;transition:background .1s}
.tr:hover{background:var(--hov)}.tr.sel{background:var(--sel);border-left-color:var(--acc)}
.tr input{margin-top:5px}
.tr .cn{min-width:0;flex:1}
.tr .og{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tr .sb{color:var(--mut);font-size:12px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex;gap:8px;align-items:center}
.tr .dx{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
.ws{background:var(--bg);display:grid;grid-template-columns:minmax(0,1fr) 300px;animation:entra .2s ease-out}
.ws.vuota{display:flex;align-items:center;justify-content:center;color:var(--mut)}
.ws .conv{display:flex;flex-direction:column;min-width:0;border-right:1px solid var(--line);min-height:0;overflow:auto}
.ws .head{background:var(--sup);border-bottom:1px solid var(--line);padding:16px 20px;position:sticky;top:0;z-index:2}
.ws .head h2{font-size:17px;margin-bottom:8px;line-height:1.3}
.thread{padding:20px;display:flex;flex-direction:column;gap:16px;flex:1}
.msg{display:flex;gap:12px}
.msg .bd{background:var(--sup);border:1px solid var(--line);border-radius:12px;border-top-left-radius:4px;padding:10px 14px;max-width:100%;min-width:0;flex:1;box-shadow:var(--sh1)}
.msg.st .bd{background:var(--accSoft);border-color:transparent;border-top-left-radius:12px;border-top-right-radius:4px;box-shadow:none}
.msg.nt .bd{background:var(--ambSoft);border-color:transparent;box-shadow:none}
.msg .mh{font-size:12px;color:var(--mut);margin-bottom:4px}.msg .mh b{color:var(--ink);font-weight:600}
.msg .tx{white-space:pre-wrap;word-break:break-word;font-size:var(--fs2);line-height:1.6}
.comp{background:var(--sup);border-top:1px solid var(--line);padding:12px 20px 16px;position:sticky;bottom:0}
.comp.nota{background:var(--ambSoft)}
.comp textarea{min-height:96px;box-shadow:none}
.prop{background:var(--sup);overflow:auto;padding:16px}
.prop section{padding:0 0 16px;margin-bottom:16px;border-bottom:1px solid var(--line)}.prop section:last-child{border-bottom:0}
.prop h3{margin-bottom:10px}
.kv{display:grid;grid-template-columns:112px minmax(0,1fr);gap:7px 10px;align-items:center}
.kv dt{color:var(--mut);font-size:12px}.kv dd{margin:0;min-width:0;word-break:break-word}
.kv select,.kv input{width:100%;height:28px;font-size:12.5px;box-shadow:none}
.sla{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:var(--gryS);margin-bottom:6px;font-size:12.5px;color:var(--ink2)}
.sla.rosso{background:var(--redSoft);color:var(--redInk)}.sla.ambra{background:var(--ambSoft);color:var(--ambInk)}.sla.verde{background:var(--grnSoft);color:var(--grnInk)}
.sla b{margin-left:auto;font-weight:600}

/* ---------- CRM */
.rec{display:grid;gap:16px;grid-template-columns:280px minmax(0,1fr) 320px;align-items:start}
.hero{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-bottom:20px}
.hero h1{font-size:22px}
.tl{display:flex;flex-direction:column}
.tl .ev{display:flex;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line);position:relative}
.tl .ev:last-child{border-bottom:0}.tl .ev.cl{cursor:pointer}.tl .ev.cl:hover{background:var(--hov)}
.tl .ic{width:28px;height:28px;border-radius:50%;background:var(--gryS);color:var(--ink2);display:flex;align-items:center;justify-content:center;flex:none}
.tl .ev.ticket .ic{background:var(--accSoft);color:var(--acc)}.tl .ev.documento .ic{background:var(--grnSoft);color:var(--grn)}.tl .ev.attivita .ic{background:var(--ambSoft);color:var(--amb)}.tl .ev.trattativa .ic{background:#ece5fd;color:#5b3cc4}
.tl .bd{min-width:0;flex:1}.tl .bd b{font-weight:500}
.nota-c{padding:12px 16px;border-bottom:1px solid var(--line);white-space:pre-wrap}.nota-c:last-child{border-bottom:0}
.nota-c.fissata{background:var(--ambSoft)}
.nota-c .m{display:block;color:var(--mut);font-size:12px;margin-top:4px;white-space:normal}
.kb{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(272px,1fr);gap:14px;overflow-x:auto;padding-bottom:12px;align-items:start}
.kc{background:var(--gryS);border-radius:var(--rc);padding:10px;min-height:160px;transition:background .15s,outline-color .15s;outline:2px dashed transparent}
.kc.over{outline-color:var(--acc);background:var(--accSoft)}
.kc h3{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;color:var(--ink2);padding:2px 4px 10px}
.kc h3 .t{display:flex;align-items:center;gap:8px}.kc h3 .nn{background:var(--sup);border-radius:10px;padding:0 7px;font-size:12px;color:var(--mut);font-weight:600;box-shadow:var(--sh1)}
.kd{background:var(--sup);border:1px solid var(--line);border-radius:8px;padding:11px 12px;margin-bottom:8px;cursor:grab;box-shadow:var(--sh1);transition:box-shadow .12s,transform .12s}
.kd:hover{box-shadow:var(--sh2);transform:translateY(-1px)}.kd:active{cursor:grabbing}
.kd.dragging{opacity:.5;transform:rotate(1.5deg)}
.kd .v{font-weight:600;font-variant-numeric:tabular-nums}
.gr{margin-bottom:20px}.gr>h3{margin:0 0 8px;display:flex;align-items:center;gap:8px}.gr.rosso>h3 .cap{color:var(--redInk)}
.gr>h3 .nn{background:var(--gryS);border-radius:10px;padding:0 7px;font-size:12px;color:var(--mut);font-weight:600}

/* ---------- report, impostazioni */
.kp{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));margin-bottom:16px}
.kp>div{background:var(--sup);border:1px solid var(--line);border-radius:var(--rc);box-shadow:var(--sh1);padding:14px 16px}
.kp .v{font:var(--t-kpi);font-variant-numeric:tabular-nums;margin:6px 0 2px}.kp .t{color:var(--ink2);font-weight:500}.kp .s{color:var(--mut);font-size:12px}
.set{display:grid;grid-template-columns:200px minmax(0,1fr);gap:28px;align-items:start}
.set-nav{display:flex;flex-direction:column;gap:2px;position:sticky;top:76px}
.set-nav button{display:flex;align-items:center;gap:10px;height:32px;padding:0 10px;border:0;background:transparent;border-radius:var(--r);cursor:pointer;color:var(--ink2);font-weight:500;text-align:left}
.set-nav button:hover{background:var(--hov)}.set-nav button.on{background:var(--sideAct);color:var(--ink)}
.set-nav button.on svg.i{color:var(--acc)}
.scelte{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(200px,250px));align-items:stretch}
.sc{border:1px solid var(--line2);border-radius:var(--rc);padding:10px;cursor:pointer;background:var(--sup);text-align:left;transition:border-color .12s,box-shadow .12s;box-shadow:var(--sh1)}
.sc:hover{border-color:var(--mut)}.sc.on{border-color:var(--acc);box-shadow:0 0 0 3px var(--accSoft)}
.sc .an{height:78px;border-radius:7px;margin-bottom:10px;border:1px solid var(--line);display:flex;overflow:hidden}
.sc .an i{display:block;height:100%}.sc .an .l{width:26%}.sc .an .r{flex:1;padding:10px;display:flex;flex-direction:column;gap:6px}
.sc .an .r u{display:block;height:7px;border-radius:3px}.sc .an .r u.k{width:70%}.sc .an .r u.m{width:45%;opacity:.6}
.sc.chiaro .an .l{background:#fbfbfc;border-right:1px solid #e7e9ee}.sc.chiaro .an .r{background:#f5f6f8}.sc.chiaro .an u{background:#d6dae1}.sc.chiaro .an u.k{background:#2f6fed}
.sc.scuro .an .l{background:#0f1318;border-right:1px solid #212832}.sc.scuro .an .r{background:#0b0e13}.sc.scuro .an u{background:#2e3643}.sc.scuro .an u.k{background:#5b8def}
.sc.auto .an .l{background:linear-gradient(90deg,#fbfbfc 50%,#0f1318 50%)}.sc.auto .an .r{background:linear-gradient(90deg,#f5f6f8 50%,#0b0e13 50%)}.sc.auto .an u{background:#8794a8}
.sc.comoda .an,.sc.compatta .an{flex-direction:column;padding:10px;gap:9px;background:var(--bg)}.sc.compatta .an{gap:4px}
.sc.comoda .an u,.sc.compatta .an u{display:block;height:8px;background:var(--line2);border-radius:3px}.sc.compatta .an u{height:5px}

/* ---------- pannello di espansione dei widget di Oggi (P7): sovrimpressione sull'area dei contenuti, sidebar esclusa */
#espanso{position:fixed;inset:0;z-index:65}
#espanso[hidden]{display:none}
.esp-velo{position:absolute;inset:0;background:rgba(11,14,19,.45)}
.esp-p{position:absolute;top:24px;right:24px;bottom:24px;left:calc(240px + 24px);display:flex;min-width:0;background:var(--sup);border:1px solid var(--line2);border-radius:12px;box-shadow:var(--sh3);overflow:hidden;transform-origin:0 0}
html[data-lato="stretto"] .esp-p{left:calc(64px + 24px)}
@media (max-width:780px){.esp-p,html[data-lato="stretto"] .esp-p{top:12px;right:12px;bottom:12px;left:12px}}
.esp-p.pieno,html[data-lato="stretto"] .esp-p.pieno{top:16px;right:16px;bottom:16px;left:16px}
.esp-in{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.esp-h{display:flex;align-items:center;gap:12px;height:56px;flex:none;padding:0 12px 0 20px;border-bottom:1px solid var(--line)}
.esp-t{font:var(--t-h2);white-space:nowrap;flex:none}
.esp-t:focus,.esp-t:focus-visible{outline:none}
.esp-ctr{display:flex;align-items:center;gap:8px;min-width:0;flex:0 1 auto}
.esp-lb{color:var(--mut);white-space:nowrap}
.esp-sw{white-space:nowrap}
.esp-chips{display:flex;align-items:center;gap:6px}
.esp-q{width:170px}
.esp-b{flex:none;gap:6px;padding:0 8px}
.esp-bt{display:none}
@media (min-width:1440px){.esp-bl .esp-bt{display:inline}}
.esp-x kbd{margin-left:2px}
.esp-c{flex:1;min-height:0;overflow:auto;padding:16px 20px 24px}
/* schede, griglia, tabelle del pannello */
.es-g{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:16px;align-items:stretch}
.es-g.fat{grid-template-columns:minmax(0,1fr) minmax(392px,34%)}
.es-8{grid-column:span 8}.es-4{grid-column:span 4}.es-12{grid-column:1/-1}
.es-g.fat>.es-8,.es-g.fat>.es-4{grid-column:auto}.es-g.fat>.es-12{grid-column:1/-1}
.es-col{display:flex;flex-direction:column;gap:16px}
.es-card{display:flex;flex-direction:column;min-width:0;background:var(--sup);border:1px solid var(--line);border-radius:var(--rc);box-shadow:var(--sh1)}
.es-ch{display:flex;align-items:center;gap:8px;min-height:44px;padding:12px 16px 0}
.es-ch h3{font:var(--t-h3)}
.es-cb{flex:1;min-width:0;padding:8px 16px 16px}
.es-card.sp0>.es-cb{padding:0}.es-card.sp0>.es-ch{padding-bottom:10px;border-bottom:1px solid var(--line)}
.es-sk{display:flex;min-height:200px;padding:8px}.es-sk .skel{flex:1}
.es-g.fat>.es-8>.es-cb{display:flex;flex-direction:column}
.es-gr{position:relative;flex:1;min-height:340px}.es-fill{position:absolute;inset:0;overflow:hidden}
.es-col .es-gr{position:static;min-height:0}
.es-kpis{display:grid;gap:12px;grid-template-columns:repeat(3,minmax(0,1fr))}
.es-kpis .kpi{padding:12px 14px 10px}.es-kpis .kpi .d{font:var(--t-small)}
.es-kpis .kpi .k{min-height:28px}
@media (min-width:1400px){.es-kpis{grid-template-columns:repeat(6,minmax(0,1fr))}}
.es-kpis.es-k4{grid-template-columns:repeat(2,minmax(0,1fr))}
@media (min-width:1100px){.es-kpis.es-k4{grid-template-columns:repeat(4,minmax(0,1fr))}}
.es-tbl{width:100%;border-collapse:collapse;font:var(--t-body)}
.es-tbl th,.es-tbl td{padding:8px;text-align:left;vertical-align:middle;border-bottom:1px solid var(--line)}
.es-tbl thead th{padding-top:4px;padding-bottom:4px;background:var(--sup2);font:var(--t-micro);letter-spacing:.04em;text-transform:uppercase;color:var(--mut);white-space:nowrap}
.es-tbl .n{text-align:right}
.es-tbl tbody tr:last-child>*{border-bottom:0}
.es-tbl tbody tr:hover>*{background:var(--hov)}
.es-tbl tr.sel>*{background:var(--sel)}
.es-rh{font-weight:500}
.es-card.sp0 .es-tbl th:first-child,.es-card.sp0 .es-tbl td:first-child{padding-left:16px}.es-card.sp0 .es-tbl th:last-child,.es-card.sp0 .es-tbl td:last-child{padding-right:16px}
.es-ord{display:inline-flex;align-items:center;gap:4px;min-height:24px;padding:0;border:0;background:none;color:inherit;font:inherit;letter-spacing:inherit;text-transform:inherit;cursor:pointer}
.es-ord:hover,.es-ord.on{color:var(--ink)}
.es-fr{display:inline-flex}.es-fr.su{transform:rotate(180deg)}
.es-sc{display:block;width:calc(100% + 12px);margin:-3px -6px;padding:3px 6px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:right;cursor:pointer;font-variant-numeric:tabular-nums}
.es-sc:hover{background:var(--hov)}.es-sc.on{background:var(--accSoft);color:var(--accInk);font-weight:600}
.es-stima{color:var(--ink2)}
.es-ytd,.es-pie{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:10px 12px;border-top:1px solid var(--line)}
.es-nota{margin:0;padding:10px 12px;color:var(--mut);border-top:1px solid var(--line)}
.es-pct.amb{color:var(--ambInk)}.es-pct.red{color:var(--redInk)}
.es-card .donut{flex-wrap:nowrap;gap:16px}.es-card .donut svg{width:128px;height:128px}
button.hbb{width:calc(100% + 12px);margin:0 -6px;padding:5px 6px;border:0;border-radius:6px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
button.hbb:hover{background:var(--hov)}button.hbb.on{background:var(--accSoft)}
/* Da fare adesso: selezione, gruppi e voci */
.es-bulk{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;padding:8px 12px;background:var(--accSoft);border-radius:var(--r);animation:scende .16s ease-out}
.es-ct th.ck,.es-ct td.ck{width:36px;padding-right:0}
.es-ct input[type=checkbox]{width:24px;height:24px}
.es-ct thead .es-az{width:1%}
.es-sh>th{background:var(--sup2);padding:8px 10px;text-transform:none;letter-spacing:0;font:var(--t-body)}
.es-shi{display:flex;align-items:center;gap:8px}.es-shi b{font:var(--t-body-m)}
.es-dot{width:8px;height:8px;border-radius:50%;background:var(--gry);flex:none}.es-dot.red{background:var(--red)}.es-dot.amb{background:var(--amb)}.es-dot.blu{background:var(--acc)}
.es-n{padding:0 7px;border-radius:10px;background:var(--gryS);color:var(--ink2);font:var(--t-small);font-weight:600}
.es-eli{display:flex;align-items:center;gap:10px;min-width:0}
.es-elt{display:flex;flex-direction:column;min-width:0;max-width:340px}
.es-lnk{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:24px;padding:0;border:0;background:none;color:var(--ink);font:var(--t-body-m);text-align:left;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.es-lnk:hover{color:var(--accInk);text-decoration:underline}.es-lnk.piatto{cursor:default}.es-lnk.piatto:hover{color:var(--ink);text-decoration:none}
.es-altre{color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.es-cl{max-width:200px;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.es-bz{display:inline-flex;align-items:center;white-space:nowrap}
.es-az{width:1%;white-space:nowrap}.es-azi{display:flex;gap:6px;justify-content:flex-end}

/* ---------- sovrapposizioni, caricamento, movimento */
#dettaglio{position:fixed;top:0;right:0;bottom:0;width:min(620px,100%);background:var(--sup);border-left:1px solid var(--line2);overflow:auto;box-shadow:var(--sh3);z-index:60;animation:drawer-in .22s cubic-bezier(.2,.8,.2,1)}
#dettaglio[hidden],#modale[hidden],#avviso[hidden],#palette[hidden]{display:none}
#dettaglio .hd{position:sticky;top:0;background:var(--sup);border-bottom:1px solid var(--line);padding:14px 20px;display:flex;align-items:center;gap:8px;z-index:2}
#dettaglio .bd{padding:20px}
#modale,#palette{position:fixed;inset:0;background:rgba(11,14,19,.45);display:flex;align-items:flex-start;justify-content:center;padding:9vh 14px;z-index:80;overflow:auto;animation:vela .15s ease-out}
#modale .sc2{background:var(--sup);border:1px solid var(--line2);border-radius:12px;padding:22px;width:min(580px,100%);box-shadow:var(--sh3);animation:pop-big .18s cubic-bezier(.2,.8,.2,1)}
#modale h3{font-size:17px;margin-bottom:14px}
/* Popup dell'OTP (#213): sopra ogni altra cosa, senza toccare ciò che c'è sotto. «opaco»: sessione finita, i dati non restano visibili. */
.uscita{position:fixed;inset:0;z-index:200;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:16px;background:var(--bg);text-align:center}
.uscita p{margin:0}
.uscita .az{display:flex;flex-wrap:wrap;gap:8px;justify-content:center}
#otp{position:fixed;inset:0;z-index:120;display:flex;overflow:auto;padding:12px;background:rgba(11,14,19,.55);animation:vela .15s ease-out}
#otp.opaco{background:var(--bg);animation:none}
#otp[hidden],#otp [hidden]{display:none}
#otp .otp-box{width:min(380px,100%);margin:auto;padding:18px;background:var(--sup);border:1px solid var(--line2);border-radius:12px;box-shadow:var(--sh3);animation:pop-big .18s cubic-bezier(.2,.8,.2,1)}
#otp h3{font-size:17px;margin:0 0 10px}
#otp .otp-c,#otp form{display:flex;flex-direction:column;gap:10px}
#otp p{margin:0}
#otp input{font-size:20px;letter-spacing:.2em;min-height:40px;width:100%}
#otp .otp-az{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
#otp .otp-az .btn{min-height:32px}
#otp a.btn{text-decoration:none}
#modale .az2{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}
#palette .pl{background:var(--sup);border:1px solid var(--line2);border-radius:14px;width:min(640px,100%);box-shadow:var(--sh3);overflow:hidden;animation:pop-big .16s cubic-bezier(.2,.8,.2,1);align-self:flex-start}
#palette .pl .in{display:flex;align-items:center;gap:10px;padding:0 16px;border-bottom:1px solid var(--line);height:52px}
#palette .pl .in input{flex:1;border:0;box-shadow:none;height:50px;font-size:15px;background:transparent;padding:0}
#palette .pl .in input:focus{box-shadow:none}
#palette .rs{max-height:min(460px,60vh);overflow:auto;padding:6px}
#palette .rs .h{padding:10px 10px 4px}
#palette .pf{display:flex;gap:14px;padding:9px 16px;border-top:1px solid var(--line);color:var(--mut);font-size:12px;background:var(--sup2)}
#avviso{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:10px;z-index:90;max-width:90vw;box-shadow:var(--sh3);display:flex;align-items:center;gap:8px;font-weight:500;animation:toast-in .2s cubic-bezier(.2,.8,.2,1)}
#avviso.e{background:var(--red);color:#fff}
#avviso .av-az{display:inline-flex;align-items:center;gap:8px;height:28px;margin-left:8px;padding:0 8px 0 10px;border:1px solid currentColor;border-radius:6px;background:transparent;color:inherit;font:var(--t-body-m);cursor:pointer}
#avviso .av-az:hover{background:color-mix(in srgb,currentColor 16%,transparent)}
#avviso .av-az kbd{color:inherit;background:transparent;border-color:currentColor;opacity:.8}
footer{padding:0 28px 22px;color:var(--mut);font-size:12px}
.skel{border-radius:6px;background:linear-gradient(90deg,var(--gryS) 25%,var(--hov) 50%,var(--gryS) 75%);background-size:200% 100%}
.skel.t{height:14px}.skel.k{height:112px;border-radius:10px}.skel.b{height:240px;border-radius:10px}
.vista-in{animation:entra .22s cubic-bezier(.2,.8,.2,1)}
@keyframes entra{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes scende{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
@keyframes pop-in{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:none}}
@keyframes pop-big{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
@keyframes vela{from{opacity:0}to{opacity:1}}
@keyframes drawer-in{from{transform:translateX(24px);opacity:.4}to{transform:none;opacity:1}}
@keyframes toast-in{from{opacity:0;transform:translate(-50%,10px)}to{opacity:1;transform:translate(-50%,0)}}
@keyframes shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@keyframes cresce{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes disegna{from{stroke-dashoffset:var(--len,600)}to{stroke-dashoffset:0}}
@keyframes sfuma{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:no-preference){
  .skel{animation:shimmer 1.4s linear infinite}
  .hb .b i,.sla-t i{animation:cresce .6s cubic-bezier(.2,.8,.2,1) both}
  svg.ch .l,svg.spk .l{stroke-dasharray:var(--len,600);animation:disegna .9s cubic-bezier(.2,.8,.2,1) both}
  svg.ch .l.tratt{animation:sfuma .9s ease-out both}
  svg.ch .ar{animation:sfuma .9s ease-out both}
  svg.ch .bar1,svg.ch .bar2{transform-origin:bottom;transform-box:fill-box;animation:cresce-y .5s cubic-bezier(.2,.8,.2,1) both}
  .tr,.li,.kd{animation:entra .24s cubic-bezier(.2,.8,.2,1) both}
  .tr:nth-child(2),.li:nth-child(2){animation-delay:.03s}.tr:nth-child(3),.li:nth-child(3){animation-delay:.06s}.tr:nth-child(4),.li:nth-child(4){animation-delay:.09s}.tr:nth-child(5),.li:nth-child(5){animation-delay:.12s}
  .donut circle.arc{animation:arco .9s cubic-bezier(.2,.8,.2,1) both}
}
@keyframes cresce-y{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes arco{from{stroke-dasharray:0 400}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media (max-width:1240px){.tk{grid-template-columns:minmax(260px,1fr)}.ws{position:fixed;top:0;right:0;bottom:0;width:min(940px,100%);z-index:55;box-shadow:var(--sh3)}.ws.vuota{display:none}.rec{grid-template-columns:1fr}.g-oggi{grid-template-columns:1fr}.set{grid-template-columns:1fr}.set-nav{flex-direction:row;position:static;overflow-x:auto}}
@media (max-width:780px){#app{grid-template-columns:1fr}#lato{position:static;height:auto;flex-direction:row;flex-wrap:nowrap;overflow-x:auto;border-right:0;border-bottom:1px solid var(--line);padding:6px 8px}.ws-sw,.user-card,.nav-sec{display:none}.nav-i{width:auto;flex:none}.nav-i.sub{padding-left:10px}.kpis{grid-template-columns:repeat(2,1fr)}.pg-h .azioni{margin-left:0}.tk{display:block;height:auto}.vw{border-right:0;border-bottom:1px solid var(--line)}.ws{grid-template-columns:1fr}.prop{display:none}.pg{padding:16px}.cmd{width:auto}}
/* grafici */
.gx-c{position:relative;overflow:hidden}
.sr{position:absolute;left:0;top:0;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
.leg-w{display:inline-flex;min-width:0}
.leg.gl{gap:4px;align-items:center}
.lgb{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border:1px solid transparent;border-radius:6px;background:none;font:inherit;font-size:12px;color:var(--ink2);cursor:pointer;transition:background .12s,color .12s}
.lgb:hover{background:var(--hov)}
.lgb .sw{width:10px;height:10px;border-radius:2px;background:var(--c);flex:none}
.lgb .sw.trt{width:16px;height:0;border-radius:0;background:none;border-top:2px dashed var(--c)}
.lgb[aria-pressed=false]{color:var(--mut)}
.lgb[aria-pressed=false] .sw{background:var(--line2)}
.lgb[aria-pressed=false] .sw.trt{background:none;border-top-color:var(--line2)}
.lgb:focus-visible,.lg-l button:focus-visible{outline:2px solid var(--ch1);outline-offset:2px}
svg.ch.gx:focus-visible{outline:2px solid var(--ch1);outline-offset:-2px}
svg.ch.gx{touch-action:pan-y}
svg.ch.gx text{font-size:12px}
svg.ch.gx .l,svg.ch.gx .ar{animation:none;stroke-dasharray:none}
svg.ch.gx .l.tratt{stroke-dasharray:5 5}
svg.ch.gx .ch3{stroke:var(--ch3)}svg.ch.gx .ch4{stroke:var(--ch4)}svg.ch.gx .ch5{stroke:var(--ch5)}
svg.ch.gx .gr.ax{stroke:var(--line2)}
svg.ch.gx .cross{stroke:var(--line2);stroke-width:1;pointer-events:none}
svg.ch.gx .pt{stroke:var(--c);fill:var(--sup);stroke-width:2;pointer-events:none}
svg.ch.gx .pt.pf{fill:var(--c)}
svg.ch.gx .hit[data-clic]{cursor:pointer}
.tip{position:fixed;z-index:95;left:0;top:0;width:max-content;min-width:200px;max-width:min(340px,92vw);padding:10px 12px;background:var(--sup);border:1px solid var(--line2);border-radius:8px;box-shadow:var(--sh3);font-size:14px;color:var(--ink);pointer-events:none;visibility:hidden;opacity:0;transition:opacity .12s}
.tip.on{visibility:visible;opacity:1;pointer-events:auto}
.tip .tp-h{font-size:13px;font-weight:600;margin-bottom:6px;color:var(--ink)}
.tip .tp-r{display:grid;grid-template-columns:10px minmax(0,1fr) auto auto;align-items:center;column-gap:8px;padding:2px 0}
.tip .tp-d{box-sizing:border-box;width:8px;height:8px;border-radius:50%;background:var(--c)}
.tip .tp-d.trt{background:none;border:2px dashed var(--c)}
.tip .tp-n{color:var(--ink2);white-space:nowrap}
.tip .tp-v{font-weight:600;text-align:right;font-variant-numeric:tabular-nums}
.tip .tp-nota{margin-top:6px;font-size:13px;color:var(--ink2);white-space:normal;max-width:260px}
.tip .tp-i{margin-top:6px;padding-top:6px;border-top:1px solid var(--line);font-size:13px;color:var(--mut)}
.tip .dl{font-size:12px;padding:0 5px;min-width:34px;justify-content:center}
.donut circle.arc{transition:stroke-width .15s ease,opacity .15s ease}
.donut svg text{pointer-events:none}
.donut svg circle.arc[data-clic]{cursor:pointer}
.donut svg circle.arc:focus{outline:none}
.lg-l button{display:flex;align-items:center;gap:8px;width:100%;padding:2px 4px;margin:0 -4px;border:0;border-radius:6px;background:none;font:inherit;color:var(--ink2);text-align:left;cursor:pointer}
.lg-l button:hover,.lg-l button.on,.lg-l div.on{background:var(--hov)}
.lg-l div.on{border-radius:6px}

/* ---------- schermi stretti (320 px, o zoom al 400%): una colonna, niente scorrimento orizzontale della pagina (WCAG 1.4.10); le tabelle scorrono dentro la loro scheda */
.set>*{min-width:0}
@media (max-width:560px){
  #barra{padding:0 10px;gap:6px}
  .crumb{flex:1;min-width:0;overflow:hidden;white-space:nowrap}.crumb .i{flex:none}
  #barra .sp{display:none}
  .cmd{width:32px;padding:0;justify-content:center;flex:none}.cmd .sp,.cmd kbd{display:none}
  #barra .btn.pri{width:32px;padding:0;flex:none}#barra .btn.pri .bt{display:none}
  .pg{padding:12px}
  .pg-h .azioni{flex-wrap:wrap}
  .kpis,.kp{grid-template-columns:minmax(0,1fr)}
  .g2,.g3{grid-template-columns:minmax(0,1fr)}
  .fbar input[type=search],.fbar input{min-width:0;width:100%}
  .campi{grid-template-columns:minmax(0,1fr)}
  .piano-r,.piano-h{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
  .card>.h{flex-wrap:wrap}
  .tabs{margin-left:0}
  /* Oggi: i riquadri e i widget uno sotto l'altro */
  .oggi-grid{grid-template-columns:minmax(0,1fr);padding:12px}
  .g-h,.g-t,.sx .g-t,.g-fat,.g-cd,.sx .g-cd,.g-and,.g-r,.g-r:last-child{grid-column:1/-1}
  .g-t,.sx .g-t{height:auto;min-height:104px}
  .g-fat,.g-and{height:420px}.g-cd,.sx .g-cd{height:400px}.g-r{height:260px}
  .oggi-h{flex-wrap:wrap;row-gap:6px}.oggi-h .sp{display:none}
  .oggi-h h1{white-space:normal}.oggi-d{white-space:normal}
  .oggi-h .seg-w,.oggi-h .ag-bw{flex-wrap:wrap}
  .wg-h{height:auto;min-height:44px;flex-wrap:wrap;row-gap:4px;padding-bottom:6px}
  .wg-t{white-space:normal}.wg-h .sp{flex:1 1 0}
  .wg-s{white-space:normal}
  .wg .leg{flex-wrap:wrap}
  .fat-k{flex-wrap:wrap;height:auto;row-gap:2px}.fat-k .sp{display:none}
  .fat-v{font:var(--t-kpi)}
  .tl-mv{max-height:none}
  .tl-d{white-space:normal}
  .ag-pop{width:min(320px,calc(100vw - 16px))}
  .ag-ban{height:auto;min-height:28px;flex-wrap:wrap;white-space:normal;padding:2px 4px 2px 10px}.ag-bt{white-space:normal}
  /* pannello di espansione */
  .esp-p,html[data-lato="stretto"] .esp-p{top:8px;right:8px;bottom:8px;left:8px}
  .esp-h{height:auto;flex-wrap:wrap;row-gap:6px;padding:8px 8px 8px 12px}
  .esp-t{white-space:normal;flex:1 1 auto;min-width:0}
  .esp-ctr{order:5;flex:1 1 100%;flex-wrap:wrap}.esp-chips{flex-wrap:wrap}.esp-q{width:100%}
  .esp-h .sp{display:none}
  .esp-c{padding:12px}
  .es-g,.es-g.fat{grid-template-columns:minmax(0,1fr)}
  .es-8,.es-4,.es-12,.es-g.fat>.es-8,.es-g.fat>.es-4,.es-g.fat>.es-12{grid-column:1/-1}
  .es-cb{overflow-x:auto}
  .es-kpis,.es-kpis.es-k4{grid-template-columns:repeat(2,minmax(0,1fr))}
  .es-gr{min-height:240px}
  .es-elt{max-width:200px}
  .es-card .donut{flex-wrap:wrap}
  .donut{gap:12px}
  #dettaglio .bd{padding:14px}
  .kv{grid-template-columns:minmax(0,1fr)}
  .kb{grid-auto-columns:minmax(240px,1fr)}
  .rec{grid-template-columns:minmax(0,1fr)}
  .esp-bt{display:none!important}
}

/* ---------- centro avvisi (campanella in barra, pagina Avvisi): gravita' sempre anche a parole, testi almeno 14 px (#57) */
.av-camp{position:relative}
.av-camp .bd{position:absolute;top:-4px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--acc);color:var(--onacc);font-size:11px;font-weight:600;line-height:18px;text-align:center;font-variant-numeric:tabular-nums;pointer-events:none}
.av-camp.crit .bd{background:var(--red);color:#fff}
.av-camp .bd[hidden]{display:none}
.av-filtri{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;padding:12px 14px;border-bottom:1px solid var(--line)}
.av-gruppo{display:flex;flex-wrap:wrap;gap:6px;align-items:center;border:0;margin:0;padding:0;min-width:0}
.av-gruppo legend{float:left;margin-right:4px;padding:0;color:var(--ink2);font-size:14px;font-weight:500}
.av-gruppo .fchip{border-style:solid;font-size:14px;height:30px}
.kpis.fat-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
.fat-pillole{display:flex;flex-direction:column;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line)}
.av-lista{list-style:none;margin:0;padding:0}
.av-voce{border-bottom:1px solid var(--line);padding:12px 16px}
.av-voce:last-child{border-bottom:0}
.av-voce.nl{border-left:3px solid var(--acc);padding-left:13px}
.av-voce.nl.critico{border-left-color:var(--red)}
.av-voce.nl .av-t{font-weight:600}
.av-top{display:flex;align-items:flex-start;gap:10px;flex-wrap:wrap}
.av-top .av-c{flex:1;min-width:220px}
.av-t{font-size:14px;color:var(--ink)}
.av-meta{font-size:14px;color:var(--mut);margin-top:2px}
.av-az{display:flex;gap:6px;flex-wrap:wrap}
.av-corpo{margin-top:10px;padding:10px 12px;background:var(--gryS);border-radius:var(--r);font-size:14px}
.av-corpo[hidden]{display:none}
.av-corpo p{margin:0 0 8px}
.av-corpo ol{margin:4px 0 10px;padding-left:22px}
.av-corpo li{margin:3px 0}
.pf-nota{margin:0;padding:10px 16px;font-size:14px;border-bottom:1px solid var(--line)}
.pf-scorri{max-width:100%}
.pf-h2{margin:0;font-size:inherit;font-weight:600}
.pf-t{min-width:760px}
.pf-t td{vertical-align:top}
.pf-t .btn[disabled]{opacity:.6;cursor:not-allowed}
.pf-st{margin:0;min-height:22px;font-size:14px}
.pf-st:focus{outline:none}
.pf-passi{margin:0;padding-left:18px;font-size:14px}
.pf-altri{margin:0;padding:8px 16px 12px 34px;font-size:14px}
.pf-er{margin:0;font-size:14px;color:var(--redInk)}
.pf-er:empty{display:none}
#modale textarea#pf-note{width:100%;min-height:120px;resize:vertical}
.imp-logo{display:block;width:72px;height:72px;border-radius:999px;object-fit:cover;border:1px solid var(--line2);background:#fff}
#modale .sc2.pf-ant{width:min(920px,100%)}
.pf-fr{display:block;width:100%;height:68vh;min-height:320px;border:1px solid var(--line2);border-radius:var(--r);background:#fff}
.av-cmd{display:block;margin:6px 0;padding:8px 10px;background:var(--sup);border:1px solid var(--line2);border-radius:var(--r);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;white-space:pre-wrap;word-break:break-all;user-select:all}

/* ---------- contrasto forzato (Windows): i bordi e l'anello del fuoco passano ai colori di sistema */
@media (forced-colors:active){
  :focus-visible{outline:2px solid Highlight}
  .btn,select,input,textarea,.fchip,.card,.kpi,.wg,.tl{border:1px solid CanvasText}
  input.sw[type=checkbox]{border:1px solid CanvasText;forced-color-adjust:none;background:Canvas}
  input.sw::after{background:CanvasText}
  input.sw:checked{background:Highlight}
  .cd-r.sel,.tl.on,.tr.sel{outline:2px solid Highlight}
  .skel{background:GrayText}
}
`;

export const CSS = FONT_CSS + BASE;

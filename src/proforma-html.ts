// HTML della proforma (A4): lo stesso documento per l'anteprima nel portale (#105: anteprima = HTML identico al PDF) e, in P3, per Gotenberg.
// Portato dal nodo n8n "Build HTML" (n8n/auto-proforma-servizio.json): stessa struttura e stessa grafica (intestazione con logo e studio, Spett.le, titolo con
// luogo e data, elenco prestazioni a livelli, totali, note, bonifico con IBAN e causale, piede fiscale). Differenze volute: niente cellulare del cliente (solo
// telefono), nessun URL esterno (il logo è solo un data URI preso dalle impostazioni), stili in un blocco con nonce al posto degli attributi style, ogni
// valore passa da escapeHtml.
// Funzione pura: nessun accesso a rete, DB o file, nessun log. Il chiamante garantisce che nulla del risultato resti su disco o nel DB (#59, #74, #97).
import { logoValidoOppure, type DatiStudio } from './studio.js';

export type TipoRigaProforma = 'progetto' | 'sottotask' | 'subsottotask';

export interface RigaProforma {
  tipo: TipoRigaProforma;
  titolo: string;
  descrizione: string;
  importo: number;
}

export interface ClienteProforma {
  ragioneSociale: string;
  indirizzo: string;
  piva: string;
  cf: string;
  sdi: string;
  pec: string;
  telefono: string;
}

export interface TotaliProforma {
  preventivo: number;
  firmatoPer: number;
  extra: number;
  spese: number;
  /** Sconto come letto (può essere negativo: si mostra solo se positivo, come in n8n). */
  sconto: number;
  totale: number;
}

export interface ModelloProforma {
  studio: DatiStudio;
  /** Data URI del logo dalle impostazioni; se non è un'immagine valida non si mostra. */
  logo: string | null;
  cliente: ClienteProforma;
  righe: RigaProforma[];
  totali: TotaliProforma;
  /** Numero come si stampa: "B1" (provvisorio, solo di elenco) in anteprima, "05/2026" quando sarà assegnato (P3). */
  numero: string;
  /** Vero: in alto compare "Anteprima" e si spiega che il numero lo assegna l'approvazione. Falso per il PDF. */
  anteprima: boolean;
  data: Date;
  /** Note al cliente (P3: si scrivono dopo l'approvazione); vuote in P2, il riquadro c'è comunque come in n8n. */
  note?: string;
  /** Causale del bonifico; se manca: "Proforma <numero> <cliente>". */
  causale?: string;
}

export interface OpzioniHtml {
  /** Nonce della Content-Security-Policy della risposta (`style-src 'nonce-…'`); senza, lo <style> non ha attributo (Gotenberg). */
  nonce?: string;
}

const sicuro = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

/** Stessa funzione del nodo n8n: & < > " ' */
export const escapeHtml = (s: unknown): string =>
  sicuro(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

const FORMATO_EURO = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const euro = (n: number): string => FORMATO_EURO.format(Number.isFinite(n) ? n : 0);

/** gg/mm/aaaa nel fuso di Roma (la data di un documento è quella italiana, #5). */
export const dataItaliana = (d: Date): string => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);

const CSS = `
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color:#111; font-size:12px; }
    @media screen {
      html { background:#dcdcdc; height:auto; }
      body { height:auto; max-width:210mm; margin:12px auto; padding:14mm; background:#fff; box-shadow:0 1px 6px rgba(0,0,0,.3); }
    }

    .wrap { width: 100%; min-height: 269mm; display: flex; flex-direction: column; }

    .anteprima { margin-bottom:10px; padding:6px 10px; border:1px solid #8a6d00; background:#fff6d6; color:#4d3b00; font-weight:700; border-radius:4px; }

    .header { display:flex; justify-content:space-between; gap:18px; align-items:flex-start; }
    .avatar { width:72px; height:72px; border-radius:999px; object-fit:cover; }
    .seller { text-align:right; line-height:1.35; }
    .seller .name { font-weight:700; letter-spacing:.2px; }
    .seller .muted { color:#444; }
    .divider { height:1px; background:#222; opacity:.25; margin:10px 0 12px; }

    .buyerbox { margin-top:10px; background:#f1f1f1; padding:10px 12px; border-radius:6px; }
    .buyergrid { display:grid; grid-template-columns:140px 1fr; gap:4px 14px; }
    .buyergrid .left { color:#333; }
    .buyergrid .right { font-weight:600; }

    .docline { margin-top:10px; }
    .docline .doc { font-weight:700; }
    .docline .num { font-weight:800; }
    .docline .place { font-style:italic; color:#222; }
    .docline .place b { font-weight:700; font-style:normal; }

    .table { width:100%; border-collapse:collapse; margin-top:12px; }
    .table th { text-align:left; font-size:11px; color:#222; padding:6px 0; }
    .table th.imp-h { text-align:right; }
    .table td { vertical-align:top; padding:8px 0; border-top:1px solid rgba(0,0,0,.15); }

    .prest-title { font-weight:700; position:relative; }
    .prest-title.parent { font-weight:700; }
    .prest-title.sub { font-weight:600; color:#222; padding-left:18px; }
    .prest-title.subsub { font-weight:500; color:#222; padding-left:40px; }

    .prest-desc {
      color:#333;
      font-size:11px;
      margin-top:2px;
      white-space:pre-line;
    }

    .imp {
      width:120px;
      text-align:right;
      font-weight:700;
      white-space:nowrap;
    }

    .subrow td { border-top:1px dashed rgba(0,0,0,.15); }
    .subsubrow td { border-top:1px dotted rgba(0,0,0,.12); }

    .marker {
      position:absolute;
      left:0;
      color:#444;
      width:18px;
      display:inline-block;
    }

    .totblock { margin-top:12px; border-top:1px solid rgba(0,0,0,.25); padding-top:10px; }
    .totrow { display:flex; justify-content:space-between; gap:12px; padding:3px 0; }
    .totrow .k { font-weight:700; }
    .totrow .v { font-weight:700; }
    .totrow.muted .k, .totrow.muted .v { font-weight:600; color:#333; }
    .totrow.total { margin-top:8px; padding-top:8px; border-top:1px solid rgba(0,0,0,.25); font-size:13px; }

    .notes { margin-top:10px; }
    .notes .lbl { font-size:11px; font-weight:700; margin-bottom:6px; }
    .notes .box { border:1px dotted rgba(0,0,0,.5); min-height:28px; padding:8px; border-radius:4px; }
    .notes .box .txt { white-space:pre-line; color:#111; }

    .bottom { margin-top: auto; padding-top: 10px; }

    .pay { border-top:1px solid rgba(0,0,0,.25); padding-top:10px; }
    .paygrid { display:grid; grid-template-columns:180px 1fr; gap:4px 14px; }
    .paygrid .k { color:#222; }
    .paygrid .v { font-weight:700; }

    .footer { margin-top:10px; font-size:10px; color:#222; }
    .fiscale { white-space:pre-line; }
    .footerbar { margin-top:8px; padding:6px 8px; background:#e9e9e9; border-radius:4px; }
`;

const riga = (r: RigaProforma): string => {
  // La riga del progetto è l'intestazione: nessun importo nella sua cella (#217). Il valore resta in `r.importo` per l'avviso sulla somma.
  const importo = r.tipo === 'progetto' ? '' : r.importo !== 0 ? escapeHtml(euro(r.importo)) : '&mdash;';
  const classeRiga = r.tipo === 'sottotask' ? 'subrow' : r.tipo === 'subsottotask' ? 'subsubrow' : '';
  const classeTitolo = r.tipo === 'sottotask' ? 'prest-title sub' : r.tipo === 'subsottotask' ? 'prest-title subsub' : 'prest-title parent';
  const titolo = r.tipo === 'progetto' ? `<div class="${classeTitolo}">${escapeHtml(r.titolo)}</div>` : `<div class="${classeTitolo}"><span class="marker">${escapeHtml('↳')}</span>${escapeHtml(r.titolo)}</div>`;
  return `
  <tr class="${classeRiga}">
    <td class="prest">
      ${titolo}
      ${r.descrizione ? `<div class="prest-desc">${escapeHtml(r.descrizione)}</div>` : ''}
    </td>
    <td class="imp">${importo}</td>
  </tr>
`;
};

/** Documento HTML completo della proforma. Tutto ciò che arriva dai dati passa da escapeHtml; nessun URL esterno, nessuno script. */
export function htmlProforma(m: ModelloProforma, o: OpzioniHtml = {}): string {
  const s = m.studio;
  const c = m.cliente;
  const t = m.totali;
  const logo = logoValidoOppure(m.logo);
  const etichetta = m.numero.replace('/', ' / ');
  const causale = m.causale ?? `Proforma ${m.numero} ${c.ragioneSociale}`.trim();
  // Pec valida solo se diversa da "-" e con la chiocciola; SDI valido se non vuoto e diverso da "-" (come n8n).
  const pec = c.pec && c.pec !== '-' && c.pec.includes('@') ? c.pec : '';
  const sdi = c.sdi && c.sdi !== '-' ? c.sdi : '';
  const recapitoFE = [pec, sdi].filter(Boolean).join(' | ') || '-';
  const nonce = o.nonce ? ` nonce="${escapeHtml(o.nonce)}"` : '';
  const pie = [`P. IVA: ${escapeHtml(s.partita_iva)}`, `CODICE FISCALE: ${escapeHtml(s.codice_fiscale)}`, ...(s.pec ? [`pec: ${escapeHtml(s.pec)}`] : [])].join(' - ');

  return `<!doctype html>
<html lang="it">
<head>
  <meta charset="utf-8">
  <title>Proforma ${escapeHtml(etichetta)}</title>
  <style${nonce}>${CSS}</style>
</head>
<body>
<div class="wrap">
${m.anteprima ? `  <div class="anteprima" role="note">Anteprima: il numero definitivo viene assegnato quando la proforma è approvata. Il numero qui sotto è solo un segnaposto.</div>\n` : ''}
  <div class="header">
    <div>${logo ? `<img class="avatar" src="${escapeHtml(logo)}" alt="Logo">` : ''}</div>
    <div class="seller">
      <div class="name">${escapeHtml(s.ragione_sociale)}</div>
      <div class="muted">Partita IVA: ${escapeHtml(s.partita_iva)}</div>
      <div class="muted">C.F.: ${escapeHtml(s.codice_fiscale)}</div>
      <div class="muted">${escapeHtml(s.indirizzo)}</div>
${s.telefono ? `      <div class="muted">Tel. ${escapeHtml(s.telefono)}</div>\n` : ''}${s.email ? `      <div class="muted">Email: ${escapeHtml(s.email)}</div>\n` : ''}    </div>
  </div>

  <div class="buyerbox">
    <div class="buyergrid">
      <div class="left">Spett.le</div><div class="right">${escapeHtml(c.ragioneSociale)}</div>
      <div class="left">Sede legale:</div><div>${escapeHtml(c.indirizzo)}</div>
      <div class="left">P. iva:</div><div>${escapeHtml(c.piva || '-')}</div>
      <div class="left">Pec | SDI:</div><div>${escapeHtml(recapitoFE)}</div>
      <div class="left">Tel:</div><div>${escapeHtml(c.telefono || '-')}</div>
      <div class="left">C.F.:</div><div>${escapeHtml(c.cf || '-')}</div>
    </div>
  </div>

  <div class="docline">
    <div class="doc">Proforma&nbsp;&nbsp;<span class="num">${escapeHtml(etichetta)}</span></div>
    <div class="place">${escapeHtml(s.citta)}, lì&nbsp;&nbsp;<b>${escapeHtml(dataItaliana(m.data))}</b></div>
  </div>

  <div class="divider"></div>

  <table class="table">
    <thead>
      <tr>
        <th>Elenco prestazioni:</th>
        <th class="imp-h">Importo</th>
      </tr>
    </thead>
    <tbody>${m.righe.map(riga).join('')}</tbody>
  </table>

  <div class="totblock">
    <div class="totrow muted">
      <div class="k">Preventivo</div>
      <div class="v">${escapeHtml(euro(t.preventivo))}</div>
    </div>

    <div class="totrow muted">
      <div class="k">Totale Provvisorio</div>
      <div class="v">${escapeHtml(euro(t.firmatoPer))}</div>
    </div>

    ${t.extra !== 0 ? `<div class="totrow muted"><div class="k">Extra</div><div class="v">${escapeHtml(euro(t.extra))}</div></div>` : ''}
    ${t.spese !== 0 ? `<div class="totrow muted"><div class="k">Spese</div><div class="v">${escapeHtml(euro(t.spese))}</div></div>` : ''}
    ${t.sconto > 0 ? `<div class="totrow muted"><div class="k">Sconto</div><div class="v">- ${escapeHtml(euro(t.sconto))}</div></div>` : ''}

    <div class="totrow total">
      <div class="k">Totale fattura proforma</div>
      <div class="v">${escapeHtml(euro(t.totale))}</div>
    </div>
  </div>

  <div class="notes">
    <div class="lbl">Note al cliente:</div>
    <div class="box">${m.note?.trim() ? `<div class="txt">${escapeHtml(m.note.trim())}</div>` : ''}</div>
  </div>

  <div class="bottom">
    <div class="pay">
      <div class="paygrid">
        <div class="k">Bonifico a favore di:</div><div class="v">${escapeHtml(s.ragione_sociale)}</div>
        <div class="k">IBAN:</div><div class="v">${escapeHtml(s.iban)}</div>
        <div class="k">Causale:</div><div class="v">${escapeHtml(causale)}</div>
      </div>
    </div>

    <div class="footer">
      <div class="fiscale">${escapeHtml(s.testo_fiscale)}</div>
      <div class="footerbar">${pie}</div>
    </div>
  </div>

</div>
</body>
</html>`;
}

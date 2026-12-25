// "Modifica" dal portale (#207, #195, #205): data, totale, stato (da pagare o pagato) e data di incasso di una proforma senza fattura o di una fattura non
// inviata. Ogni modifica va prima in ClickUp e poi nel DB; il numero non è mai modificabile. Le fatture inviate, le note di credito, gli annullati e i riservati
// non si toccano (#9).
//  - La finestra del portale riceve i valori di adesso della task (`leggiModifica`) e manda solo i campi toccati insieme a ciò che mostrava: se in ClickUp
//    proprio uno di quei campi è cambiato nel frattempo, non si sovrascrive (409 `valore_cambiato` con i valori nuovi).
//  - Si scrive solo ciò che in ClickUp è diverso, quindi ripetere la richiesta è innocuo.
//  - ClickUp non accetta qualcosa: il DB non cambia; se una parte era già scritta lo si dice e l'allineamento riporta il DB a ClickUp.
// Nel DB, nei log e nel registro: solo numeri, id di task e nomi dei campi (#59, #74).
import type pg from 'pg';
import { mezzanotteRoma } from './api-crm.js';
import { scriviAudit } from './audit.js';
import { norm } from './business-clickup.js';
import { T_DATA, T_NUMERO, numeroScritto, trova } from './clickup-campi.js';
import { ErroreClickUp, chiaveDocumento, contieneChiave, type CampoLista, type TaskDettaglio, type ValoreCampo } from './clickup.js';
import { clickUpNonDisponibile, type PortaleClickUp } from './clickup-cache.js';
import type { Config } from './config.js';
import { ErroreCrm } from './crm-ops.js';
import { inTransazione } from './db.js';
import { perRef, refConversione, type Documento } from './documenti.js';
import { STATI_PAGATA, STATO_PAGATA, controllaOrdineData, fattureInClickUp, scopriCampiFattura, testoCampo, type ChiFattura } from './fattura-sdi.js';
import { conLockDocumento } from './lock-documento.js';
import { giornoValido, importoValido, impostaIncasso, oggiRoma, registraPagamento, togliIncasso } from './pagamenti.js';
import { STATO_PF_INVIATA } from './proforma-approvazione.js';
import { vero } from './proforme-da-approvare.js';
import { significato, type SignificatoStato } from './storico-clickup.js';
import { fatturaDiProforma } from './sql.js';
import type { ArchivioTransito } from './transito.js';

export type StatoModifica = 'da_pagare' | 'pagato';
export interface ValoriModifica {
  /** AAAA-MM-GG. */
  data: string | null;
  totale: number | null;
  stato: StatoModifica;
  /** AAAA-MM-GG. */
  incasso: string | null;
}
export type CampoModifica = keyof ValoriModifica;
export interface RichiestaModifica {
  /** I valori che la finestra mostrava. */
  prima: ValoriModifica;
  /** Solo i campi toccati. */
  nuovi: Partial<ValoriModifica>;
}

export interface DepsModifica {
  pool: pg.Pool;
  cfg: Pick<Config, 'clickup'>;
  portale?: PortaleClickUp;
  transito: ArchivioTransito;
  /** Solo codici e id: mai valori. */
  log: { warn(o: object, msg: string): void };
  ora?: () => Date;
}

const NOMI: Record<CampoModifica, string> = { data: 'data', totale: 'totale', stato: 'stato', incasso: 'data di incasso' };
const ko = (stato: 400 | 404 | 409 | 422 | 502, codice: string, messaggio: string, extra: Record<string, unknown> = {}) => new ErroreCrm(stato, messaggio, { codice, ...extra });
const cent = (n: number): number => Math.round(n * 100);
const inviato = () => ko(409, 'documento_inviato', 'Il documento risulta inviato allo SDI: non si modifica (si corregge con la nota di credito).');

/** Il documento, se chi chiede lo vede e il suo tipo e stato nel DB permettono la modifica. */
async function carica(deps: DepsModifica, chi: ChiFattura, ref: string): Promise<Documento> {
  const d = await perRef(deps.pool, ref);
  if (!d || (chi.ambito.business !== null && (d.business === null || !chi.ambito.business.includes(d.business)))) throw ko(404, 'documento_non_trovato', 'documento non trovato');
  if (d.tipo === 'nota_credito') throw ko(409, 'non_modificabile', 'Una nota di credito non si modifica.');
  if (d.stato === 'annullato') throw ko(409, 'documento_annullato', 'Il documento è annullato: non si modifica.');
  if (d.stato === 'riservato') throw ko(409, 'non_modificabile', 'Il documento è in lavorazione: non si modifica.');
  if (!d.clickup_task_id) throw ko(409, 'task_mancante', 'Il documento non ha una task in "proforme e fatture": non si può modificare da qui.');
  return d;
}

interface Contesto {
  d: Documento;
  cu: NonNullable<Config['clickup']>;
  portale: PortaleClickUp;
  task: TaskDettaglio;
  lista: string;
  campiLista: CampoLista[];
  id: { data?: string; totale?: string; altroTotale?: string; dataIncasso?: string; pagata?: string };
  /** Fattura: la proforma dello stesso documento, se è nel DB. */
  proformaId?: string;
  significato: SignificatoStato | undefined;
}

const giornoTask = (t: TaskDettaglio, id?: string): string | null => {
  const ms = Number(testoCampo(t, id));
  return testoCampo(t, id) !== '' && Number.isFinite(ms) && ms > 0 ? oggiRoma(new Date(ms)) : null;
};
const importoTask = (t: TaskDettaglio, id?: string): number | null => {
  const s = testoCampo(t, id);
  const n = Number(s.replace(',', '.'));
  return s !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

/** Task di adesso (mai dalla cache) e controlli: è la task di questo documento e il suo stato permette la modifica. */
async function leggiContesto(deps: DepsModifica, d: Documento): Promise<Contesto> {
  const cu = deps.cfg.clickup;
  const portale = deps.portale;
  if (!cu || !portale) throw ko(409, 'flusso_non_attivo', 'ClickUp non è configurato: non si può modificare.');
  if (d.tipo === 'proforma') {
    const f = await deps.pool.query(`SELECT 1 FROM documenti f, (SELECT $1::bigint AS id, $2::text AS clickup_task_id) p WHERE ${fatturaDiProforma('p', 'f')} LIMIT 1`, [d.id, d.clickup_task_id]);
    if (f.rows.length) throw ko(409, 'gia_fatturata', 'Per questa proforma esiste già la fattura: non si modifica.');
  }
  let task: TaskDettaglio;
  try {
    task = await portale.taskDiretta(d.clickup_task_id!);
  } catch (e) {
    if (e instanceof ErroreClickUp && e.status >= 400 && e.status < 500 && e.status !== 429) throw ko(409, 'task_non_trovata', 'La task del documento non si trova più in ClickUp.');
    throw e;
  }
  const lista = cu.listId.fattura;
  if (task.archiviata || (task.lista !== lista && task.lista !== cu.listId.proforma)) throw ko(409, 'task_non_valida', 'La task del documento è archiviata o non è nella lista "proforme e fatture".');
  const campiLista = await portale.campiLista(lista);
  const c = scopriCampiFattura(campiLista, cu.campi);
  const idNumero = d.tipo === 'fattura' ? c.numero.id : trova(campiLista, ['nr-proforma'], T_NUMERO, cu.campi.numero.proforma).id;
  const numero = testoCampo(task, idNumero);
  const sua = numeroScritto(numero) ? Number(numero) === d.numero : contieneChiave(testoCampo(task, cu.campi.chiave), chiaveDocumento(d.tipo as 'proforma' | 'fattura', d.anno, d.numero));
  if (!sua) throw ko(409, 'task_non_corrisponde', 'La task in ClickUp non porta il numero di questo documento: controlla la task.');
  if (d.tipo === 'proforma' && (numeroScritto(testoCampo(task, c.numero.id)) || vero(testoCampo(task, c.flag.id))))
    throw ko(409, 'gia_fatturata', 'In ClickUp la task ha già una fattura: la proforma non si modifica.');
  const s = significato(task.stato);
  if (s === 'annullata') throw ko(409, 'documento_annullato', 'In ClickUp il documento è annullato: non si modifica.');
  // "Inviata" lo decide ClickUp quando lo stato si riconosce, altrimenti il DB.
  if (s === 'completata' || s === 'conclusa_contanti') throw inviato();
  if ((d.stato === 'inviato_sdi' || d.stato === 'consegnato') && s !== 'aperta' && s !== 'pagata') throw inviato();
  let proformaId: string | undefined;
  if (d.tipo === 'fattura') {
    proformaId = (
      await deps.pool.query<{ id: string }>(`SELECT p.id FROM documenti p, documenti f WHERE f.id = $1 AND p.tipo = 'proforma' AND p.stato <> 'annullato' AND ${fatturaDiProforma('p', 'f')} ORDER BY p.id DESC LIMIT 1`, [d.id])
    ).rows[0]?.id;
  }
  return {
    d,
    proformaId,
    cu,
    portale,
    task,
    lista,
    campiLista,
    significato: s,
    id: {
      data: d.tipo === 'fattura' ? c.data.id : trova(campiLista, ['d-documento'], T_DATA, cu.campi.dataDocumento).id,
      totale: d.tipo === 'fattura' ? c.totale.id : c.totaleProforma.id,
      altroTotale: d.tipo === 'fattura' ? c.totaleProforma.id : c.totale.id,
      dataIncasso: c.dataIncasso.id,
      pagata: c.pagata.id,
    },
  };
}

/** I valori mostrati nella finestra: quelli della task; dove il campo è vuoto, quelli del DB. */
async function valoriAttuali(deps: DepsModifica, x: Contesto): Promise<ValoriModifica> {
  const { d, task, id } = x;
  const db = (
    await deps.pool.query<{ data: string; pagamento: string | null }>(
      `SELECT to_char(data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS data, to_char(data_pagamento, 'YYYY-MM-DD') AS pagamento FROM documenti WHERE id = $1`,
      [d.id],
    )
  ).rows[0]!;
  const incasso = giornoTask(task, id.dataIncasso) ?? db.pagamento;
  const pagato = x.significato === 'pagata' || (x.significato !== 'aperta' && d.tipo === 'fattura' && db.pagamento !== null);
  return { data: giornoTask(task, id.data) ?? db.data, totale: importoTask(task, id.totale) ?? Number(d.totale), stato: pagato ? 'pagato' : 'da_pagare', incasso };
}

export async function leggiModifica(deps: DepsModifica, chi: ChiFattura, ref: string): Promise<{ valori: ValoriModifica }> {
  const x = await leggiContesto(deps, await carica(deps, chi, ref));
  return { valori: await valoriAttuali(deps, x) };
}

interface Scrittura {
  nome: string;
  fa: () => Promise<void>;
}

async function scriviClickUp(deps: DepsModifica, x: Contesto, scritture: Scrittura[]): Promise<void> {
  const salvati: string[] = [];
  for (const [i, s] of scritture.entries()) {
    try {
      await s.fa();
    } catch (e) {
      if (!(e instanceof ErroreClickUp) && !clickUpNonDisponibile(e)) throw e;
      deps.log.warn({ evento: 'modifica_clickup_fallita', task: x.task.id, ...(e instanceof ErroreClickUp ? { status: e.status } : {}) }, 'modifica: ClickUp non aggiornato');
      const mancanti = scritture.slice(i).map((y) => y.nome);
      const perche = e instanceof ErroreClickUp && e.status === 400 ? 'ClickUp ha rifiutato un valore' : 'ClickUp non risponde';
      const stato = e instanceof ErroreClickUp && e.status === 400 ? 422 : 502;
      if (!salvati.length) throw ko(stato, stato === 422 ? 'clickup_ha_rifiutato' : 'clickup_non_disponibile', `${perche}. Non salvato: ${mancanti.join(', ')}.`, { non_salvati: mancanti });
      throw ko(stato, 'salvataggio_parziale', `${perche}. Salvato in ClickUp: ${salvati.join(', ')}. Non salvato: ${mancanti.join(', ')}. Il portale si riallinea da ClickUp entro pochi minuti.`, { salvati, non_salvati: mancanti });
    }
    salvati.push(s.nome);
  }
}

/** Le stesse modifiche nel DB, sul documento riletto e bloccato. Restituisce i nomi dei campi cambiati. */
async function scriviDb(deps: DepsModifica, chi: ChiFattura, x: Contesto, n: { data?: string; totale?: number; incasso?: string | null }, inClickUp: string[]): Promise<string[]> {
  return inTransazione(deps.pool, async (db) => {
    const d = (
      await db.query<{ stato: string; anno: number; numero: number; tipo: string; business: string | null; totale: string; giorno: string; data: string; pagamento: string | null; ha_pagamento: boolean }>(
        `SELECT d.stato, d.anno, d.numero, d.tipo, d.business, d.totale::text AS totale, to_char(d.data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD') AS giorno,
                COALESCE((SELECT s.dettaglio->>'data_fattura' FROM storico s WHERE s.documento_id = d.id AND s.dettaglio ? 'data_fattura' ORDER BY s.id DESC LIMIT 1),
                         to_char(d.data_riserva AT TIME ZONE 'Europe/Rome', 'YYYY-MM-DD')) AS data,
                to_char(d.data_pagamento, 'YYYY-MM-DD') AS pagamento, EXISTS (SELECT 1 FROM pagamenti p WHERE p.documento_id = d.id) AS ha_pagamento
           FROM documenti d WHERE d.id = $1 FOR UPDATE OF d`,
        [x.d.id],
      )
    ).rows[0]!;
    const annota = (dettaglio: object) => db.query('INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) VALUES ($1, $2, $2, $3)', [x.d.id, d.stato, JSON.stringify({ da: 'clickup', ...dettaglio })]);
    const campi = new Set(inClickUp);
    const totale = n.totale !== undefined && cent(n.totale) !== cent(Number(d.totale)) ? n.totale : undefined;
    const data = n.data !== undefined && (n.data !== d.data || n.data !== d.giorno) ? n.data : undefined;
    if (totale !== undefined) {
      await db.query('UPDATE documenti SET totale = $2 WHERE id = $1', [x.d.id, totale.toFixed(2)]);
      campi.add(NOMI.totale);
    }
    if (totale !== undefined && x.proformaId !== undefined) {
      const p = await db.query<{ stato: string; totale: string }>('SELECT stato, totale::text AS totale FROM documenti WHERE id = $1 FOR UPDATE', [x.proformaId]);
      const prima = p.rows[0]!;
      if (cent(totale) !== cent(Number(prima.totale))) {
        await db.query('UPDATE documenti SET totale = $2 WHERE id = $1', [x.proformaId, totale.toFixed(2)]);
        await db.query('INSERT INTO storico(documento_id, da_stato, a_stato, dettaglio) VALUES ($1, $2, $2, $3)', [x.proformaId, prima.stato, JSON.stringify({ da: 'clickup', totale, totale_prima: Number(prima.totale) })]);
        campi.add(NOMI.totale);
      }
    }
    if (data !== undefined) {
      if (data !== d.giorno) await db.query('UPDATE documenti SET data_riserva = $2 WHERE id = $1', [x.d.id, mezzanotteRoma(data)]);
      campi.add(NOMI.data);
    }
    if (totale !== undefined || data !== undefined)
      await annota({
        ...(totale !== undefined ? { totale, totale_prima: Number(d.totale) } : {}),
        ...(data !== undefined ? { data, data_prima: d.data, ...(d.tipo === 'fattura' ? { data_fattura: data } : {}) } : {}),
      });
    // L'incasso sta nel DB solo sulle fatture; l'annotazione dice all'allineamento che cosa c'è adesso in ClickUp.
    if (d.tipo === 'fattura' && n.incasso !== undefined && n.incasso !== d.pagamento) {
      const importo = totale ?? Number(d.totale);
      if (n.incasso === null) await togliIncasso(db, x.d.id);
      else if (!d.ha_pagamento && importo > 0) await registraPagamento(db, x.d.id, { importo, data: n.incasso, metodo: 'altro', riferimento: `clickup:${d.anno}|fattura|${d.numero}`, da: chi.sub });
      else await impostaIncasso(db, x.d.id, { data: n.incasso, totale: importo, da: chi.sub });
      await annota({ incasso_clickup: { segnato: n.incasso !== null, data: n.incasso } });
      campi.add(NOMI.incasso);
    }
    if (campi.size) await scriviAudit(db, { chi: chi.sub, ruolo: chi.ruoli, rete: chi.rete, azione: 'documento.modificato', oggetto: x.d.ref, business: d.business, dettagli: { numero: d.numero, anno: d.anno, tipo: d.tipo, campi: [...campi] } });
    return [...campi];
  });
}

async function modifica(deps: DepsModifica, chi: ChiFattura, ref: string, r: RichiestaModifica): Promise<{ campi: string[] }> {
  const x = await leggiContesto(deps, await carica(deps, chi, ref));
  const attuali = await valoriAttuali(deps, x);
  const toccati = (Object.keys(r.nuovi) as CampoModifica[]).filter((k) => r.nuovi[k] !== undefined);
  // Cambiato in ClickUp dopo l'apertura della finestra, e non proprio nel valore richiesto: non si sovrascrive.
  const cambiati = toccati.filter((k) => attuali[k] !== r.prima[k] && attuali[k] !== r.nuovi[k]);
  if (cambiati.length) throw ko(409, 'valore_cambiato', `In ClickUp è cambiato nel frattempo: ${cambiati.map((k) => NOMI[k]).join(', ')}. Controlla il valore nuovo e salva di nuovo.`, { campi: cambiati, valori: attuali });

  const oggi = oggiRoma(deps.ora?.() ?? new Date());
  const { data, totale, stato } = r.nuovi;
  if (data !== undefined && !giornoValido(data)) throw ko(400, 'data_non_valida', 'La data non è valida: scegli un giorno del calendario.');
  if (totale !== undefined && !importoValido(totale)) throw ko(400, 'importo_non_valido', 'Totale non valido: maggiore di zero, al massimo due decimali.');
  const finale = stato ?? attuali.stato;
  // `undefined`: l'incasso non si tocca.
  let incasso: string | null | undefined;
  if (finale === 'pagato' && (stato !== undefined || r.nuovi.incasso !== undefined)) {
    incasso = r.nuovi.incasso === undefined ? (attuali.incasso ?? oggi) : (r.nuovi.incasso ?? oggi);
    if (!giornoValido(incasso)) throw ko(400, 'data_non_valida', 'La data di incasso non è valida.');
    if (incasso > oggi) throw ko(400, 'data_futura', 'La data di incasso non può essere futura.');
  } else if (finale === 'da_pagare') {
    if (r.nuovi.incasso) throw ko(400, 'incasso_senza_pagato', 'La data di incasso vale solo con lo stato "Pagato".');
    if (stato !== undefined || r.nuovi.incasso === null) incasso = null;
  }

  if (data !== undefined) {
    // Il numero porta il suo anno: la data non ne esce (#5). Una fattura, già numerata, sta anche in ordine con le vicine e non è futura (#113).
    // Vale solo per le scritture dal portale: la lettura da ClickUp non blocca nulla (#207).
    if (Number(data.slice(0, 4)) !== x.d.anno) throw ko(400, 'data_altro_anno', `La data deve essere dell’anno ${x.d.anno}, lo stesso del numero. Nulla è stato salvato.`);
    if (x.d.tipo === 'fattura') {
      if (data > oggi) throw ko(400, 'data_documento_futura', 'La data della fattura non può essere futura. Nulla è stato salvato.');
      const inClickUp = fattureInClickUp(await x.portale.taskDocumenti(x.lista), x.cu, x.campiLista, scopriCampiFattura(x.campiLista, x.cu.campi));
      await controllaOrdineData(deps.pool, x.d, data, inClickUp, 'Nulla è stato salvato.');
    }
  }

  if (data !== undefined || totale !== undefined) {
    const p = await deps.pool.query<{ ok: boolean }>(`SELECT has_column_privilege(current_user, 'documenti', 'totale', 'UPDATE') AND has_column_privilege(current_user, 'documenti', 'data_riserva', 'UPDATE') AS ok`);
    if (!p.rows[0]!.ok) throw ko(409, 'migrazione_013_mancante', 'Data e totale non si possono modificare: manca la migrazione 013. Nulla è stato salvato.');
  }
  const mancanti = [data !== undefined && !x.id.data && 'data', totale !== undefined && !x.id.totale && 'totale', incasso !== undefined && !x.id.dataIncasso && 'd-incasso'].filter((v): v is string => Boolean(v));
  if (mancanti.length) throw ko(422, 'campi_fattura_mancanti', `Nella lista "proforme e fatture" manca il campo ${mancanti.join(', ')} (o è doppio o di tipo diverso): nulla è stato salvato.`, { mancanti });

  // Solo ciò che in ClickUp è diverso da quello richiesto; lo stato per ultimo.
  const scritture: Scrittura[] = [];
  const campo = (nome: string, id: string, valore: ValoreCampo | null) => scritture.push({ nome, fa: () => x.portale.impostaCampo(x.task.id, x.lista, id, valore) });
  if (totale !== undefined) {
    // Proforma e fattura hanno sempre lo stesso importo (#111.2): si scrive anche l'altra metà se c'è (documento nel DB o valore nella task).
    const altra = x.id.altroTotale && (x.proformaId !== undefined || testoCampo(x.task, x.id.altroTotale) !== '') ? x.id.altroTotale : undefined;
    for (const [id, nome] of [[x.id.totale!, NOMI.totale], [altra, x.d.tipo === 'fattura' ? 'totale proforma' : 'totale fattura']] as const) {
      const attuale = importoTask(x.task, id);
      if (id && (attuale === null || cent(attuale) !== cent(totale))) campo(nome!, id, totale);
    }
  }
  if (data !== undefined && giornoTask(x.task, x.id.data) !== data) campo(NOMI.data, x.id.data!, mezzanotteRoma(data).getTime());
  if (typeof incasso === 'string' && giornoTask(x.task, x.id.dataIncasso) !== incasso) campo(NOMI.incasso, x.id.dataIncasso!, mezzanotteRoma(incasso).getTime());
  if (incasso === null && testoCampo(x.task, x.id.dataIncasso) !== '') campo(NOMI.incasso, x.id.dataIncasso!, null);
  if (stato !== undefined && x.id.pagata && vero(testoCampo(x.task, x.id.pagata)) !== (stato === 'pagato')) campo('casella pagata', x.id.pagata, stato === 'pagato');
  // Verso "da pagare" si scrive solo da "pagata": una task non ancora inviata non deve risultare inviata.
  if (stato !== undefined && (stato === 'pagato' ? x.significato !== 'pagata' : x.significato === 'pagata')) {
    const stati = await x.portale.statiLista(x.lista);
    const nomi: readonly string[] = stato === 'pagato' ? STATI_PAGATA : [STATO_PF_INVIATA];
    const nome = nomi.map((n) => stati.find((s) => norm(s.nome) === norm(n))?.nome).find((n) => n !== undefined) ?? (stato === 'pagato' ? STATO_PAGATA : STATO_PF_INVIATA);
    scritture.push({ nome: NOMI.stato, fa: () => x.portale.aggiorna(x.task.id, x.lista, { stato: nome }).then(() => undefined) });
  }
  await scriviClickUp(deps, x, scritture);

  const campi = await scriviDb(deps, chi, x, { data, totale, incasso }, scritture.map((s) => s.nome).filter((n) => n !== 'casella pagata' && n !== 'totale proforma' && n !== 'totale fattura'));
  // Il PDF approvato e non ancora inviato porta data e totale di prima: si rigenera.
  if (data !== undefined || totale !== undefined) deps.transito.togli(`${x.d.ref}|pf`);
  return { campi };
}

/** Un lavoro alla volta sul documento, con gli stessi lock di approvazione, invio, annullo (ref) e "Inviata SDI" (ref della conversione). */
export async function modificaDocumento(deps: DepsModifica, chi: ChiFattura, ref: string, r: RichiestaModifica): Promise<{ campi: string[] }> {
  const d = await carica(deps, chi, ref);
  return conLockDocumento(deps.pool, ref, () => (d.tipo === 'proforma' ? conLockDocumento(deps.pool, refConversione(d.id), () => modifica(deps, chi, ref, r)) : modifica(deps, chi, ref, r)));
}

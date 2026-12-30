// Sezione Fatturazione del portale (#46): letture filtrabili (le scritture stanno in api-fatture.ts e pagamenti.ts). Chi non vede gli importi (ruolo assistenza) non ha questa sezione.
import type { Allineamento, TaskDoppia, VistaClickUp } from './allineamento-clickup.js';
import { mezzanotteRoma } from './api-crm.js';
import type { Interrogabile } from './db.js';
import type { Tipo } from './config.js';
import { ErroreCrm, nonDisponibile } from './crm-ops.js';
import type { ClientiDocumenti, SchedaCliente, StatoClienti } from './clienti-documenti.js';
import { chiaveDocumento } from './clickup.js';
import { COLONNE_PAGAMENTO, STATO_PAGAMENTO, type StatoPagamento } from './pagamenti.js';
import { gruppoDocumento, gruppoStato, type Gruppo } from './stato-gruppi.js';
import type { Stato } from './stati.js';
import { TOT_DOC, TOT_FIRMATO, NOTA_DI_FATTURA, Condizioni, escludiNascosti, ATTIVITA_DOC, DA_VERIFICARE, businessDocumenti, fatturaDiProforma, limiteOffset, perIlike, type Ambito } from './sql.js';

/** Valore del filtro `gruppo` per i documenti senza gruppo ("Non verificato"): non è uno stato mostrato (GRUPPI). */
export const NON_VERIFICATO = 'non_verificato';
/** Le origini con un nome proprio (#212): tutte le altre fonti stanno sotto ClickUp. I valori di `fonte` nel DB non cambiano. */
const FONTI_A_SE = ['stripe', 'gocardless'];

export interface FiltroDocumenti {
  tipo?: string[];
  stato?: string[];
  /** Stato mostrato (#197, src/stato-gruppi.ts); i documenti "Non verificato" non rientrano in nessun gruppo. */
  gruppo?: (Gruppo | typeof NON_VERIFICATO)[];
  /** Origine (#212): `clickup` comprende ogni fonte che non è tra FONTI_A_SE. */
  fonte?: string[];
  business?: string[];
  anno?: number;
  q?: string;
  /** Testo da cercare nel nome del cliente (S3-D): si traduce in clienti di ClickUp e poi nei documenti collegati. Non è mai salvato né registrato. */
  cliente?: string;
  da?: string;
  a?: string;
  importoMin?: number;
  importoMax?: number;
  /** Stato di pagamento (solo fatture non annullate): una o più tra pagata, scaduta, da_pagare. */
  pagamento?: StatoPagamento[];
  /** Intervallo di scadenza, estremi inclusi (AAAA-MM-GG). Le fatture senza scadenza non rientrano mai. */
  scadenzaDa?: string;
  scadenzaA?: string;
  /**
   * Solo le proforme approvate che aspettano ancora un passo del flusso fattura (#111.1): stato 'creato', task ClickUp presente, e nessuna fattura collegata oppure
   * la fattura già riservata o creata ma non ancora inviata allo SDI ("Riprendi", #4). Si combina con gli altri filtri (ambito, business, ordine, limite, offset);
   * `totale` della risposta è il numero di righe che corrispondono, così la pagina può caricarne altre senza un tetto fisso.
   */
  daFatturare?: boolean;
  ordine?: 'recenti' | 'vecchi' | 'importo' | 'numero';
  limite?: number;
  offset?: number;
}

const ORDINI = {
  recenti: 'd.data_riserva DESC, d.id DESC',
  vecchi: 'd.data_riserva ASC, d.id ASC',
  importo: 'totale DESC, d.id DESC',
  numero: 'd.anno DESC, d.tipo, d.numero DESC',
} as const;

/**
 * Per le proforme: la fattura nata dalla conversione (#31) come { ref, numero, anno, stato }, altrimenti null (anche per le fatture).
 * Il legame non è nel DB come riferimento al cliente o alla proforma (#74, #83): è il ref della conversione dal portale o la stessa task ClickUp (fatturaDiProforma).
 * Proforma e fattura sono legate dalla task anche con attività diverse (import dello storico, #189); a chi non è owner si mostra solo quella della stessa attività
 * della proforma, quindi non si rivela mai un documento di un'altra attività. Le fatture annullate non contano.
 * Senza indice sulla task è una scansione per ogni proforma restituita: va bene per una pagina di elenco o un dettaglio, non per l'esportazione (dove non si calcola).
 */
const fatturaCollegata = (ambito: Ambito) => `(SELECT jsonb_build_object('ref', f.ref, 'numero', f.numero, 'anno', f.anno, 'stato', f.stato) FROM documenti f
   WHERE d.tipo = 'proforma' AND ${fatturaDiProforma('d', 'f')}${ambito.business === null ? '' : ' AND f.business IS NOT DISTINCT FROM d.business'} ORDER BY f.id LIMIT 1)`;

function richiedi(ambito: Ambito) {
  if (!ambito.soldi) throw new ErroreCrm(403, 'la sezione Fatturazione non è disponibile per questo ruolo');
}

/**
 * `esporta` toglie il limite di pagina (fino a 5000 righe) per il CSV: il cliente non c'è mai nel CSV (niente dati personali su file, #59).
 * `clienti` (S3-D) dà il nome del cliente alle righe della pagina, letto da ClickUp senza salvarlo, e risolve il filtro per cliente;
 * senza, il filtro per cliente non è disponibile (501) e le righe hanno `cliente: null` e `clienti_stato: 'non_disponibile'`.
 */
/**
 * Ciò che ClickUp dice del documento, per lo schermo (#191): `clickup` (stato, verificato, ora della lettura, pulsanti non più validi, collegamento) e
 * l'attività del campo Business anche quando il DB non è ancora aggiornato (senza la 012). Gli annullati restano come nel DB.
 */
function conClickUp<T extends Record<string, unknown>>(x: T, ambito: Ambito, al?: Allineamento): T & { clickup?: VistaClickUp } {
  const task = x.clickup_task_id as string | null;
  if (!al || !task) return x;
  const attivita = al.attivita(task);
  const business = attivita !== null && (ambito.business === null || ambito.business.includes(attivita)) ? attivita : x.business;
  const vista = x.stato === 'annullato' ? undefined : al.vista(task);
  return { ...x, business, ...(vista ? { clickup: vista } : {}) };
}

type RigaClickUp = TaskDoppia & { gruppo: Gruppo | null };

/**
 * Numeri doppi in ClickUp per chi chiede (#194): le chiavi `tipo|anno|numero` da segnalare e le task di quei numeri che nel DB non ci sono con quel numero. A chi non è
 * owner contano solo le task delle sue attività (o di un documento che già vede): con una sola task visibile non c'è segnale, che rivelerebbe l'altra.
 */
async function numeriDoppi(pool: Interrogabile, ambito: Ambito, al?: Allineamento): Promise<{ chiavi: Set<string>; soloClickUp: RigaClickUp[] }> {
  const gruppi = al?.doppi() ?? [];
  if (!al || !gruppi.length) return { chiavi: new Set(), soloClickUp: [] };
  const nelDb = (
    await pool.query('SELECT tipo, anno, numero, clickup_task_id, business FROM documenti WHERE clickup_task_id = ANY($1::text[])', [gruppi.flat().map((t) => t.task_id)])
  ).rows as { tipo: string; anno: number; numero: number; clickup_task_id: string; business: string | null }[];
  const suoi = await businessDocumenti(pool, ambito);
  const nascosti = new Set(al.nascosti());
  const documentiDi = (t: TaskDoppia) => nelDb.filter((d) => d.tipo === t.tipo && d.clickup_task_id === t.task_id);
  const visibile = (t: TaskDoppia) =>
    !nascosti.has(t.task_id) && (suoi === null || (t.attivita !== null && suoi.includes(t.attivita)) || documentiDi(t).some((d) => d.business !== null && suoi.includes(d.business)));
  const doppi = gruppi.map((g) => g.filter(visibile)).filter((g) => g.length > 1);
  return {
    chiavi: new Set(doppi.map((g) => chiaveDocumento(g[0]!.tipo, g[0]!.anno, g[0]!.numero))),
    soloClickUp: doppi
      .flat()
      // Fuori solo se il suo documento ha quello stesso numero: cambiato in ClickUp, il numero nuovo non lo mostrerebbe nessuna riga.
      .filter((t) => !t.propria && !documentiDi(t).some((d) => d.anno === t.anno && d.numero === t.numero))
      // La bozza di ClickUp si mostra "Bozza"; per il resto valgono le regole di un documento con la sua task.
      .map((t) => ({ ...t, gruppo: gruppoStato({ stato: t.significato === 'bozza' ? 'riservato' : 'creato', conTask: true, significato: t.significato, pagato: t.tipo === 'fattura' && t.incassoSegnato }) })),
  };
}

const ORDINI_CLICKUP: Record<keyof typeof ORDINI, (a: RigaClickUp, b: RigaClickUp) => number> = {
  recenti: (a, b) => (b.data ?? '').localeCompare(a.data ?? ''),
  vecchi: (a, b) => (a.data ?? '9999').localeCompare(b.data ?? '9999'),
  importo: (a, b) => (b.totale ?? -1) - (a.totale ?? -1),
  numero: (a, b) => b.anno - a.anno || a.tipo.localeCompare(b.tipo) || b.numero - a.numero,
};

/**
 * Gli stessi filtri dell'elenco sulle righe che stanno solo in ClickUp. `b` e `delCliente` sono quelli già calcolati per il DB. Pagamento,
 * scadenza e "da fatturare" esistono solo per i documenti del DB: con uno di questi non ce n'è nessuna.
 * Sono task di ClickUp: per l'origine passano senza filtro o con `clickup`.
 */
function filtraClickUp(righe: RigaClickUp[], f: FiltroDocumenti, b: string[] | null, delCliente: string[] | null, stati: [string, string][]): RigaClickUp[] {
  if ((f.fonte?.length && !f.fonte.includes('clickup')) || f.pagamento?.length || f.scadenzaDa || f.scadenzaA || f.daFatturare) return [];
  const nomeStato = new Map(stati);
  const cliente = delCliente && new Set(delCliente);
  const q = f.q?.toLowerCase();
  const passa = (x: RigaClickUp) => {
    if (b !== null && (x.attivita === null || !b.includes(x.attivita))) return false;
    if (f.tipo?.length && !f.tipo.includes(x.tipo)) return false;
    // Come per il DB: un annullato vale il valore "annullato", gli altri lo stato di ClickUp (`cu:<nome>`).
    if (f.stato?.length && !f.stato.includes(x.significato === 'annullata' ? 'annullato' : `cu:${nomeStato.get(x.task_id)}`)) return false;
    if (f.gruppo?.length && !f.gruppo.includes(x.gruppo ?? NON_VERIFICATO)) return false;
    if (f.anno && x.anno !== f.anno) return false;
    if (f.da || f.a) {
      if (!x.data) return false;
      const quando = mezzanotteRoma(x.data).getTime();
      if ((f.da && quando < Date.parse(f.da)) || (f.a && quando >= Date.parse(f.a))) return false;
    }
    if (f.importoMin !== undefined && !(x.totale !== null && x.totale >= f.importoMin)) return false;
    if (f.importoMax !== undefined && !(x.totale !== null && x.totale <= f.importoMax)) return false;
    if (q && !`${x.numero}/${x.anno}`.includes(q)) return false;
    return !cliente || cliente.has(x.task_id);
  };
  return righe.filter(passa).sort(ORDINI_CLICKUP[f.ordine ?? 'recenti']);
}

/** `al` (#191): lo stato mostrato e il filtro Stato seguono ClickUp; i valori `cu:<nome>` del filtro sono gli stati di ClickUp. */
export async function elencoDocumenti(pool: Interrogabile, ambito: Ambito, f: FiltroDocumenti, esporta = false, clienti?: ClientiDocumenti, al?: Allineamento) {
  richiedi(ambito);
  const cond = new Condizioni();
  const b = await businessDocumenti(pool, ambito, f.business);
  if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
  escludiNascosti(cond, al?.nascosti() ?? []);
  if (f.tipo?.length) cond.aggiungi('d.tipo = ANY(?)', f.tipo);
  const noti = al?.statiNoti() ?? [];
  if (f.stato?.length) {
    const delDb = f.stato.filter((s) => !s.startsWith('cu:'));
    const diClickUp = new Set(f.stato.filter((s) => s.startsWith('cu:')).map((s) => s.slice(3)));
    const parti: string[] = [];
    // Lo stato del DB vale per i documenti che non hanno uno stato letto in ClickUp (e per gli annullati).
    if (delDb.length) parti.push(`(d.stato = ANY(${cond.parametro(delDb)}::text[]) AND (d.stato = 'annullato' OR d.clickup_task_id IS NULL OR d.clickup_task_id <> ALL(${cond.parametro(noti.map(([id]) => id))}::text[])))`);
    if (diClickUp.size) parti.push(`(d.stato <> 'annullato' AND d.clickup_task_id = ANY(${cond.parametro(noti.filter(([, n]) => diClickUp.has(n)).map(([id]) => id))}::text[]))`);
    cond.fissa(`(${parti.join(' OR ')})`);
  }
  if (f.fonte?.length) {
    const scelte = `d.fonte = ANY(${cond.parametro(f.fonte)}::text[])`;
    cond.fissa(f.fonte.includes('clickup') ? `(${scelte} OR d.fonte <> ALL(${cond.parametro(FONTI_A_SE)}::text[]))` : scelte);
  }
  if (f.anno) cond.aggiungi('d.anno = ?', f.anno);
  if (f.daFatturare) {
    // Stessa regola di sdi_daFatturare in src/ui/fattura-sdi.ts, calcolata nel DB: conta la prima fattura non annullata della proforma. Delle proforme prese da
    // ClickUp solo quelle che lì risultano "pf inviata" o "pagata".
    const inCorso = al?.esclusioni().inCorso ?? [];
    cond.fissa(`(d.tipo = 'proforma' AND (d.fonte <> 'storico' OR d.clickup_task_id = ANY(${cond.parametro(inCorso)}::text[])) AND d.stato = 'creato' AND d.clickup_task_id IS NOT NULL
      AND COALESCE((SELECT f.stato FROM documenti f WHERE ${fatturaDiProforma('d', 'f')} ORDER BY f.id LIMIT 1), 'nessuna') IN ('nessuna', 'riservato', 'creato'))`);
    // Già fatturata o annullata in ClickUp: non è da fatturare, salvo una fattura del servizio rimasta a metà (si riprende).
    const no = al?.esclusioni().nonDaFatturare ?? [];
    if (no.length) cond.fissa(`(d.clickup_task_id <> ALL(${cond.parametro(no)}::text[]) OR EXISTS (SELECT 1 FROM documenti f WHERE ${fatturaDiProforma('d', 'f')} AND f.stato IN ('riservato', 'creato')))`);
  }
  if (f.da) cond.aggiungi('d.data_riserva >= ?::timestamptz', f.da);
  if (f.a) cond.aggiungi('d.data_riserva < ?::timestamptz', f.a);
  // Il filtro per cliente non passa più dalla copia dei clienti nel DB (#59, #74): si cerca il nome tra i clienti di ClickUp, si prendono i documenti
  // collegati (relazione cliente-rif) e si restringe il DB per id della task. ClickUp giù = 502: un filtro non si ignora in silenzio.
  let delCliente: string[] | null = null;
  if (f.cliente) {
    if (!clienti) throw nonDisponibile();
    delCliente = await clienti.documentiDelCliente(f.cliente);
    cond.aggiungi('d.clickup_task_id = ANY(?)', delCliente);
  }
  if (f.q) {
    cond.aggiungi(
      `(d.ref ILIKE ? OR (d.numero::text || '/' || d.anno::text) ILIKE ?)`,
      perIlike(f.q),
    );
  }
  if (f.importoMin !== undefined) cond.aggiungi(`${TOT_DOC} >= ?`, f.importoMin);
  if (f.importoMax !== undefined) cond.aggiungi(`${TOT_DOC} <= ?`, f.importoMax);
  // "scaduta" (viste salvate, vecchi collegamenti) vale "da incassare": i valori mostrati sono due.
  if (f.pagamento?.length) cond.aggiungi(`${STATO_PAGAMENTO} = ANY(?)`, [...new Set(f.pagamento.map((x) => (x === 'scaduta' ? 'da_pagare' : x)))]);
  if (f.scadenzaDa) cond.aggiungi('d.scadenza >= ?::date', f.scadenzaDa);
  if (f.scadenzaA) cond.aggiungi('d.scadenza <= ?::date', f.scadenzaA);
  // Il gruppo dipende anche dallo stato di ClickUp in RAM: si calcola con la stessa funzione dello schermo sui documenti che superano gli altri filtri,
  // poi si restringe la query, così totale, somma e pagine restano coerenti. Va per ultimo tra le condizioni.
  if (f.gruppo?.length) {
    const voluti = new Set<string>(f.gruppo);
    const candidati = await pool.query(`SELECT d.id, d.stato, d.clickup_task_id, d.data_pagamento FROM documenti d ${cond.where}`, [...cond.params]);
    const ids = (candidati.rows as { id: string; stato: string; clickup_task_id: string | null; data_pagamento: unknown }[]).filter((x) => voluti.has(gruppoDocumento(x, al) ?? NON_VERIFICATO)).map((x) => x.id);
    cond.aggiungi('d.id = ANY(?::bigint[])', ids);
  }
  const { limite, offset } = esporta ? { limite: 5000, offset: 0 } : limiteOffset(f.limite, f.offset);
  // Il cliente non è nel DB (#84, #92): si legge da ClickUp solo per le righe della pagina (sotto), mai per riga.
  const r = await pool.query(
    `SELECT d.ref, d.tipo, d.anno, d.numero, d.stato, d.fonte, ${esporta ? `COALESCE(${ATTIVITA_DOC}, '${DA_VERIFICARE}')` : ATTIVITA_DOC} AS business, d.data_riserva, d.clickup_task_id, ${COLONNE_PAGAMENTO},
            ${esporta ? 'NULL::jsonb' : fatturaCollegata(ambito)} AS fattura_collegata, ${TOT_DOC} AS totale, count(*) OVER()::int AS n_totale,
            COALESCE(sum(${TOT_FIRMATO}) FILTER (WHERE d.stato <> 'annullato') OVER(), 0) AS somma_totale
       FROM documenti d ${cond.where} ORDER BY ${ORDINI[f.ordine ?? 'recenti']} LIMIT ${cond.parametro(limite)} OFFSET ${cond.parametro(offset)}`,
    cond.params,
  );
  const righe = r.rows as (Record<string, unknown> & { n_totale: number; somma_totale: string; clickup_task_id: string | null })[];
  const base = {
    totale: righe[0]?.n_totale ?? 0,
    // Somma dei documenti non annullati che corrispondono ai filtri (su tutta la selezione, non solo sulla pagina); le note di credito si sottraggono (#124).
    somma: Number(righe[0]?.somma_totale ?? 0),
  };
  const pulite = righe.map(({ n_totale: _n, somma_totale: _s, ...resto }) => resto);
  const mostra = <T extends (typeof pulite)[number]>(x: T) => ({ ...conClickUp(x, ambito, al), gruppo: gruppoDocumento(x as unknown as Parameters<typeof gruppoDocumento>[0], al) });
  if (esporta) return { ...base, documenti: pulite.map(mostra) };
  // Numeri doppi (#194): il segnale sulle righe del DB e, a parte, le task che stanno solo in ClickUp. Totale, somma e pagine restano quelli del DB.
  const doppi = await numeriDoppi(pool, ambito, al);
  const soloClickUp = filtraClickUp(doppi.soloClickUp, f, b, delCliente, noti);
  const letti: { stato: StatoClienti; nomi: Map<string, string> } = clienti
    ? await clienti.nomi([...pulite.map((x) => x.clickup_task_id), ...soloClickUp.map((x) => x.task_id)].filter((t): t is string => Boolean(t)))
    : { stato: 'non_disponibile', nomi: new Map() };
  return {
    ...base,
    /** `ok` o `non_disponibile` (ClickUp non risponde o non è configurato): le righe hanno comunque tutti i dati del DB. */
    clienti_stato: letti.stato,
    documenti: pulite.map((x) => ({
      ...mostra(x),
      cliente: (x.clickup_task_id && letti.nomi.get(x.clickup_task_id)) || null,
      ...(doppi.chiavi.has(chiaveDocumento(x.tipo as 'proforma' | 'fattura', x.anno as number, x.numero as number)) ? { numero_doppio: true } : {}),
    })),
    ...(soloClickUp.length
      ? {
          solo_clickup: soloClickUp.map((x) => ({
            tipo: x.tipo, anno: x.anno, numero: x.numero, data_riserva: x.data, totale: x.totale, business: x.attivita, gruppo: x.gruppo,
            numero_doppio: true, url: x.url, cliente: letti.nomi.get(x.task_id) ?? null,
          })),
        }
      : {}),
  };
}

/** Dettaglio di un documento; `clienti` (S3-D) aggiunge `scheda_cliente` (nome, P.IVA, email letti da ClickUp, mai salvati) e `cliente_stato`. */
export async function dettaglioDocumento(pool: Interrogabile, ambito: Ambito, ref: string, clienti?: ClientiDocumenti, al?: Allineamento) {
  richiedi(ambito);
  const cond = new Condizioni();
  cond.aggiungi('d.ref = ?', ref);
  const b = await businessDocumenti(pool, ambito);
  if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
  // Un documento nascosto risponde come uno che non esiste.
  escludiNascosti(cond, al?.nascosti() ?? []);
  const r = await pool.query(
    `SELECT d.ref, d.tipo, d.anno, d.numero, d.stato, d.fonte, ${ATTIVITA_DOC} AS business, d.data_riserva, d.clickup_task_id, d.note_annullo, ${COLONNE_PAGAMENTO}, ${fatturaCollegata(ambito)} AS fattura_collegata, ${NOTA_DI_FATTURA} AS nota_credito_collegata, ${TOT_DOC} AS totale FROM documenti d ${cond.where}`,
    cond.params,
  );
  const d = r.rows[0] as Record<string, unknown> | undefined;
  if (!d) return undefined;
  const [storico, pagamenti] = await Promise.all([
    // Le annotazioni dell'allineamento (data, totale, incasso letti in ClickUp) e dell'email (#219) che non cambiano lo stato non sono passaggi.
    pool.query(`SELECT s.quando, s.da_stato, s.a_stato FROM storico s JOIN documenti d ON d.id = s.documento_id
      WHERE d.ref = $1 AND ((s.dettaglio->>'da' IS DISTINCT FROM 'clickup' AND s.dettaglio->>'da' IS DISTINCT FROM 'email') OR s.da_stato IS DISTINCT FROM s.a_stato) ORDER BY s.id`, [ref]),
    // Gli incassi registrati (restano anche dopo che lo stato pagata è stato tolto: la tabella è append-only). `registrato_da` è un sub, non un nome.
    pool.query(
      `SELECT p.importo, to_char(p.data, 'YYYY-MM-DD') AS data, p.metodo, p.registrato_da, p.creato_il FROM pagamenti p JOIN documenti d ON d.id = p.documento_id WHERE d.ref = $1 ORDER BY p.id`,
      [ref],
    ),
  ]);
  // Il cliente si legge da ClickUp solo dopo aver verificato che il documento è nell'ambito (la query sopra); senza task del documento non c'è cliente.
  const taskId = d.clickup_task_id as string | null;
  const cliente: { stato: StatoClienti; scheda: SchedaCliente | null } = !clienti
    ? { stato: 'non_disponibile', scheda: null }
    : taskId
      ? await clienti.scheda(taskId, d.tipo as Tipo)
      : { stato: 'ok', scheda: null };
  // Lo storico del DB non ha lo stato di ClickUp: ogni valore passa dalla stessa funzione, senza task.
  const gruppoPassato = (s: Stato | null) => (s ? gruppoStato({ stato: s, conTask: false, significato: null, pagato: false }) : null);
  const passi = (storico.rows as { quando: Date; da_stato: Stato | null; a_stato: Stato }[]).map((s) => ({ ...s, da_gruppo: gruppoPassato(s.da_stato), a_gruppo: gruppoPassato(s.a_stato) }));
  const gruppo = gruppoDocumento(d as unknown as Parameters<typeof gruppoDocumento>[0], al);
  return { ...conClickUp(d, ambito, al), gruppo, storico: passi, pagamenti: pagamenti.rows, scheda_cliente: cliente.scheda, cliente_stato: cliente.stato };
}

/** Totali per mese e tipo, per la barra di riepilogo della sezione (non annullati). */
export async function riepilogoMensile(pool: Interrogabile, ambito: Ambito, f: Pick<FiltroDocumenti, 'business' | 'anno'>) {
  richiedi(ambito);
  const cond = new Condizioni();
  cond.fissa(`d.stato <> 'annullato'`);
  const b = await businessDocumenti(pool, ambito, f.business);
  if (b !== null) cond.aggiungi('d.business = ANY(?)', b);
  cond.aggiungi('d.anno = ?', f.anno ?? new Date().getFullYear());
  const r = await pool.query(
    `SELECT to_char(d.data_riserva AT TIME ZONE 'Europe/Rome', 'MM') AS mese, d.tipo, count(*)::int AS n, COALESCE(sum(${TOT_DOC}), 0) AS totale
       FROM documenti d ${cond.where} GROUP BY 1, 2 ORDER BY 1, 2`,
    cond.params,
  );
  return r.rows;
}

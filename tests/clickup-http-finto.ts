// ClickUp finto a livello HTTP, per le prove della lettura delle righe e di `misura:proforme`. Si comporta come quello vero per ciò che conta qui:
// GET /task/{id}?include_subtasks=true dà solo i figli diretti; GET /list/{id}/task?subtasks=true dà tutti i livelli, a pagine. Dati FINTI.
import { ID_REALI } from '../scripts/locale/sola-lettura.js';

export interface TaskFinta {
  id: string;
  nome: string;
  parent?: string;
  stato?: string;
  descrizione?: string;
  /** Campi custom per nome; '' = campo vuoto (ClickUp lo manda senza valore). */
  campi?: Record<string, string>;
  ordine: number;
}

const campo = (id: string, name: string, type: string) => ({ id, name, type });
export const CAMPI_PROGETTI = [
  campo('f-pub', 'pubTrackId', 'short_text'), campo('f-pf', 'proforma', 'checkbox'), campo('f-pfc', 'pf-creata', 'checkbox'), campo('f-cli', 'cliente', 'tasks'),
  campo('f-firm', 'Firmato per', 'currency'), campo('f-sc', 'Sconto appl.', 'currency'), campo('f-ex', 'Extra', 'currency'), campo('f-sp', 'spese', 'currency'),
  campo('f-vpf', 'valorepf', 'formula'), campo('f-prev', 'Preventivo', 'currency'), campo('f-mail', 'email lavoro', 'email'), campo('f-inv', 'inviapf', 'date'),
];
const CAMPI_CLIENTI = [
  campo('c-az', 'Azienda', 'short_text'), campo('c-piva', 'P.iva', 'short_text'), campo('c-ind', 'Indirizzo', 'short_text'), campo('c-email', 'email lavoro', 'email'),
];

export interface OpzioniFinto {
  task: TaskFinta[];
  /** Quanto impiega ClickUp a rispondere. */
  rispostaMs?: number;
  /** Quante task di altri progetti stanno nella lista: servono a fare più pagine. */
  riempitivo?: number;
  /** Il filtro `statuses[]` è ignorato. */
  filtroIgnorato?: boolean;
  /** Cosa rende la lista di diverso dalla GET singola (in ritardo, tronca). */
  alteraLista?: (t: Record<string, unknown>) => Record<string, unknown> | undefined;
  /** Risposta al posto di quella normale (429, 401…). */
  intercetta?: (url: URL) => Response | undefined;
}

export function clickUpHttpFinto(o: OpzioniFinto) {
  const chiamate: { metodo: string; percorso: string; t: number }[] = [];
  const task = [...o.task];
  for (let i = 0; i < (o.riempitivo ?? 0); i++) task.push({ id: `zz${i}`, nome: 'altro', parent: 'altro-progetto', stato: 'done', campi: { 'Firmato per': '1' }, ordine: 10_000 + i });
  const grezza = (t: TaskFinta, conDescrizione: boolean, lista: string) => {
    const campi = t.parent ? CAMPI_PROGETTI.filter((c) => c.name === 'Firmato per') : lista === ID_REALI.listaClienti ? CAMPI_CLIENTI : CAMPI_PROGETTI;
    return {
      id: t.id,
      name: t.nome,
      parent: t.parent ?? null,
      status: { status: t.stato ?? 'to do', type: t.stato === 'done' ? 'done' : 'open' },
      date_created: String(1_700_000_000_000 + t.ordine * 1000),
      orderindex: String(t.ordine),
      list: { id: lista },
      ...(conDescrizione ? { markdown_description: t.descrizione ?? '' } : {}),
      custom_fields: campi.map((c) => {
        const v = t.campi?.[c.name];
        if (v === undefined || v === '') return { id: c.id, type: c.type };
        return { id: c.id, type: c.type, value: c.type === 'tasks' ? v.split(',').map((id) => ({ id, name: 'Cliente Segreto' })) : v };
      }),
    };
  };
  const rispondi = (corpo: unknown, status = 200) => new Response(JSON.stringify(corpo), { status });
  const fetchFn = (async (indirizzo: string, init: RequestInit) => {
    const url = new URL(String(indirizzo));
    const percorso = url.pathname.replace('/api/v2', '');
    chiamate.push({ metodo: String(init.method), percorso: `${percorso}${url.search}`, t: Date.now() });
    if (o.rispostaMs) await new Promise((r) => setTimeout(r, o.rispostaMs));
    const speciale = o.intercetta?.(url);
    if (speciale) return speciale;
    const parti = percorso.split('/').filter(Boolean);
    const listaDi = (t: TaskFinta) => (t.id.startsWith('cli') ? ID_REALI.listaClienti : ID_REALI.proformeLista);
    if (parti[0] === 'task') {
      const t = task.find((x) => x.id === parti[1]);
      if (!t) return rispondi({}, 404);
      return rispondi({ ...grezza(t, true, listaDi(t)), subtasks: task.filter((x) => x.parent === t.id).sort((a, b) => a.ordine - b.ordine).map((x) => grezza(x, true, listaDi(x))) });
    }
    if (parti[0] === 'space') return rispondi({ name: 'visual' });
    if (parti[0] === 'list' && parti[2] === 'field') return rispondi({ fields: parti[1] === ID_REALI.listaClienti ? CAMPI_CLIENTI : CAMPI_PROGETTI });
    if (parti[0] === 'list' && !parti[2]) return rispondi({ statuses: [{ status: 'to do', type: 'open', orderindex: 0 }, { status: 'done', type: 'done', orderindex: 1 }] });
    if (parti[0] === 'list' && parti[2] === 'task') {
      const stati = o.filtroIgnorato ? [] : url.searchParams.getAll('statuses[]');
      const sub = url.searchParams.get('subtasks') === 'true';
      const conDescrizione = url.searchParams.get('include_markdown_description') === 'true';
      // La lista vera manda le task in un altro ordine rispetto alla GET del progetto: qui dall'ultima alla prima.
      const tutte = task
        .filter((t) => listaDi(t) === parti[1] && (sub || !t.parent) && (stati.length === 0 || stati.includes(t.stato ?? 'to do')))
        .sort((a, b) => b.ordine - a.ordine)
        .flatMap((t) => {
          const g = grezza(t, conDescrizione, listaDi(t));
          const x = o.alteraLista ? o.alteraLista(g) : g;
          return x ? [x] : [];
        });
      const pagina = Number(url.searchParams.get('page') ?? 0);
      return rispondi({ tasks: tutte.slice(pagina * 100, (pagina + 1) * 100), last_page: (pagina + 1) * 100 >= tutte.length });
    }
    return rispondi({}, 404);
  }) as unknown as typeof fetch;
  return { fetchFn, chiamate, task };
}

/** Un progetto con 18 sottotask (14 "done", 4 aperte), nipoti sotto una madre finita (s01) e sotto una non finita (s15), e la scheda del cliente. */
export function progettoGrande(n = 18): TaskFinta[] {
  const t: TaskFinta[] = [
    { id: 'p1', nome: 'Progetto Segreto', descrizione: 'DESCRIZIONE-SEGRETA', campi: { pubTrackId: 'a', proforma: 'true', cliente: 'cli1', 'Firmato per': '1777', valorepf: '1800', 'email lavoro': 'x@y.example' }, ordine: 1 },
    { id: 'cli1', nome: 'Cliente Segreto', campi: { Azienda: 'Azienda Segreta', 'P.iva': '09876543217', Indirizzo: 'Via Segreta 1', 'email lavoro': 'segreta@example.org' }, ordine: 2 },
  ];
  for (let i = 1; i <= n; i++) {
    const id = `s${String(i).padStart(2, '0')}`;
    t.push({ id, nome: `Fase Segreta ${i}`, descrizione: `testo segreto ${i}`, parent: 'p1', stato: i <= n - 4 ? 'done' : 'to do', campi: { 'Firmato per': i === 2 ? '' : `${100 + i}` }, ordine: 10 + i });
  }
  const aperta = `s${String(Math.max(1, n - 3)).padStart(2, '0')}`;
  t.push(
    { id: 'n1', nome: 'Nipote Segreto A', descrizione: 'riga segreta a', parent: 's01', stato: 'done', campi: { 'Firmato per': '11' }, ordine: 101 },
    { id: 'n2', nome: 'Nipote Segreto B', descrizione: 'riga segreta b', parent: 's01', stato: 'done', campi: { 'Firmato per': '12' }, ordine: 102 },
    { id: 'n3', nome: 'Nipote Segreto C', parent: 's01', stato: 'done', campi: { 'Firmato per': '' }, ordine: 103 },
    { id: 'n4', nome: 'Nipote Segreto D', descrizione: 'riga segreta d', parent: aperta, stato: 'done', campi: { 'Firmato per': '14' }, ordine: 104 },
  );
  return t;
}

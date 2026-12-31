// Portale operativo in locale, per vederlo e provarlo sul Mac (mai in produzione, mai con dati veri).
//
// Cosa avvia:
//  - il VERO servizio (stesso codice, stesso DB Postgres locale delle migrazioni 001-007) su 127.0.0.1:4381;
//  - dati di esempio SOLO qui (#49): documenti, attività e utenti di prova. Clienti, CRM e ticket non sono nel DB (#59, #74): le loro
//    schermate sono vuote o dicono "non disponibile" finché non saranno su ClickUp (S3, #72);
//  - un accesso locale su http://127.0.0.1:4380/dashboard che inserisce da solo la sessione del ruolo scelto, senza Keycloak.
//    Ascolta solo su 127.0.0.1 ed è solo per prove: in produzione il login è Keycloak.
//
// Uso:  npx tsx scripts/locale/portale-locale.ts [--clickup-vero] [owner|amministrazione|assistenza]
// Prima serve il DB:  bash scripts/locale/avvia-db.sh
//
// Con --clickup-vero (#148, `npm run locale:clickup`, docs/locale-clickup.md): il portale legge il ClickUp VERO, SOLO in lettura. Il token si chiede qui
// con prompt nascosto (non si scrive su disco né si stampa). Le scritture sono bloccate in due punti: nel proxy (lista bianca,
// scripts/locale/sola-lettura.ts) e nel client ClickUp (`soloLettura`, 403 `locale_sola_lettura`). Nessuno scanner né lavoro periodico; Brevo e Gotenberg finti.
import http from 'node:http';
import pg from 'pg';
import { caricaConfig } from '../../src/config.js';
import { creaPool } from '../../src/db.js';
import { COOKIE_SESSIONE, firma, nomeCookie } from '../../src/dashboard-auth.js';
import { costruisci } from '../../tests/helpers.js';
import { ENV_TEST } from '../../tests/setup/env.js';
import { creaClickUp } from '../../src/clickup.js';
import { creaClienteEmailFinto } from '../../src/email-brevo.js';
import { decidiRichiesta, envClickUpVero, ID_REALI } from './sola-lettura.js';
import { chiaveLista, componiListe } from '../../src/proforme-liste.js';
import { leggiNascosto } from './chiedi-chiave-nascosta.js';

const args = process.argv.slice(2);
const CLICKUP_VERO = args.includes('--clickup-vero');
const RUOLO = (args.find((a) => !a.startsWith('--')) ?? 'owner') as 'owner' | 'amministrazione' | 'assistenza';
// Il token ClickUp vero: chiesto qui, con prompt nascosto sul terminale, dopo l'avvio del DB (lo fa clickup-vero.sh): così non entra nell'ambiente di npm, npx o tsx.
// Eccezione dichiarata: se CLICKUP_API_TOKEN è già esportato nel terminale lo si usa (e lo si toglie subito dall'ambiente del processo). Mai stampato, mai su disco, mai nei log.
let tokenClickUp = '';
if (CLICKUP_VERO) {
  tokenClickUp = (process.env.CLICKUP_API_TOKEN ?? '').trim();
  delete process.env.CLICKUP_API_TOKEN;
  if (!tokenClickUp) {
    tokenClickUp = (await leggiNascosto('Token ClickUp (non si vede mentre scrivi, non viene salvato): ', process.stdin, process.stderr).catch((e: Error) => {
      console.error(e.message === 'senza_terminale' ? 'Serve un terminale per inserire il token ClickUp nascosto: lancia `npm run locale:clickup` da un terminale.' : 'Annullato.');
      process.exit(1);
    })).trim();
  }
  if (!tokenClickUp) {
    console.error('Token vuoto: esco.');
    process.exit(1);
  }
}
if (!['owner', 'amministrazione', 'assistenza'].includes(RUOLO)) throw new Error('ruolo: owner, amministrazione o assistenza');
// Porte insolite apposta: 8080 e 8081 sono spesso occupate da altri server di sviluppo (es. Expo/Metro).
const PORTA_APP = 4381;
const PORTA_PORTALE = 4380;
const PG_PORTA = 55433;
const SEGRETO = 'locale-'.padEnd(40, 'x');
const URL_PORTALE = `http://127.0.0.1:${PORTA_PORTALE}`;
// Attività = id degli spazi ClickUp (#73): reti (Wisp-Internet), visual (Studio 3D & Render), heyciar. Gli stessi della migrazione 007.
const RETI = '901510121735';
const VISUAL = '90158195857';
const HEYCIAR = '1201170000006998';

// ------------------------------------------------------------------ configurazione di prova (non sono segreti)
const cfg = caricaConfig({
  ...(CLICKUP_VERO ? envClickUpVero(ENV_TEST, tokenClickUp) : ENV_TEST),
  PG_HOST: '127.0.0.1',
  PG_PORT: String(PG_PORTA),
  APP_PG_PASS: 'app_locale',
  KEYCLOAK_ISSUER: 'http://localhost:8180/realms/locale',
  KEYCLOAK_CLIENT_ID: 'locale',
  KEYCLOAK_CLIENT_SECRET: 'segreto-locale-non-usato',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_PORTALE,
});

// ------------------------------------------------------------------ DB e dati di esempio (solo se il DB è vuoto)
const admin = new pg.Pool({ host: '127.0.0.1', port: PG_PORTA, user: 'postgres', password: 'locale', database: 'fatturazione', max: 2 });
const pool = creaPool(cfg.pg);

async function datiDiEsempio() {
  const vuoto = (await admin.query('SELECT count(*)::int AS n FROM documenti')).rows[0].n === 0;
  if (!vuoto) return false;
  // attività: id degli spazi ClickUp (#73). La migrazione 007 le inserisce già (heyciar archiviata, #79): qui solo per un DB locale senza la 007.
  await admin.query(`INSERT INTO business (id, colore, stato, aggiornato_da) VALUES
    ('${RETI}','#0f9a93','attivo','locale'), ('${VISUAL}','#7a6fe0','attivo','locale'), ('${HEYCIAR}','#2f6fed','archiviato','locale') ON CONFLICT DO NOTHING`);
  const doc = (ref: string, tipo: string, n: number, biz: string, stato: string, importo: number, fonte: string, giorni: number) =>
    admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, data_riserva, totale) VALUES ($1, $7::int, $2, $3, $4, $5, $6, $8, now() - ($9::int * interval '1 day'), $10)`, [
      ref, tipo, n, fonte, biz, stato, new Date().getFullYear(), JSON.stringify({ rata: 'unica' }), giorni, importo + 20,
    ]);
  await doc('d1', 'fattura', 1, HEYCIAR, 'creato', 120, 'stripe', 40);
  await doc('d2', 'fattura', 2, RETI, 'inviato_sdi', 300, 'gocardless', 25);
  await doc('d3', 'fattura', 3, RETI, 'consegnato', 300, 'gocardless', 5);
  await doc('d4', 'proforma', 4, VISUAL, 'annullato', 900, 'clickup', 12);
  await admin.query(`INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1,'fattura',3), ($1,'proforma',4) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = EXCLUDED.ultimo`, [new Date().getFullYear()]);
  await admin.query(`INSERT INTO risposte_rapide (nome, testo, creato_da) VALUES
    ('Presa in carico', 'Buongiorno {{cliente}}, abbiamo preso in carico la sua richiesta ({{rif}}) e le risponderemo appena possibile. {{agente}}', 'demo@locale'),
    ('Richiesta di informazioni', 'Buongiorno {{cliente}}, per procedere ci servirebbero alcune informazioni in più: può indicarci quando si è verificato il problema? {{agente}}', 'demo@locale'),
    ('Chiusura', 'Buongiorno {{cliente}}, la sua richiesta ({{rif}}) risulta risolta. Se serve altro risponda pure a questo messaggio. {{agente}}', 'demo@locale')`);
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('anna','{assistenza}'), ('luca','{amministrazione}')`); // solo sub e ruoli (#76)
  return true;
}


/**
 * Dati di prova per la home (cruscotto #51): fatture di tre anni, proforme senza fattura, un buco di numerazione, un documento riservato da giorni,
 * fatture senza incasso tracciato, un evento fermo e attività dell'utente di prova. Si inseriscono una sola volta, anche su un DB locale già popolato.
 */
async function datiCruscotto() {
  if ((await admin.query(`SELECT 1 FROM documenti WHERE ref = 'demo|marcatore'`)).rowCount) return false;
  const oggi = new Date();
  const anno = oggi.getFullYear();
  const mese = oggi.getMonth() + 1;
  const attivita = [HEYCIAR, RETI, VISUAL];
  // Nel DB non ci sono dati del cliente né righe (#74): payload senza dati personali; il legame proforma-fattura è la task ClickUp in comune (#83).
  const inserisci = (ref: string, tipo: string, a: number, n: number, biz: string, stato: string, fonte: string, importo: number, quando: string, taskId: string | null = null) =>
    admin.query(`INSERT INTO documenti (ref, anno, tipo, numero, fonte, business, stato, payload, data_riserva, totale, clickup_task_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11)`, [
      ref, a, tipo, n, fonte, biz, stato, JSON.stringify({ rata: 'unica' }), quando, importo, taskId,
    ]);
  const maxNum = async (a: number, tipo: string) => Number((await admin.query(`SELECT COALESCE(max(numero), 0) AS m FROM documenti WHERE anno = $1 AND tipo = $2`, [a, tipo])).rows[0].m);
  // fatture mensili: tre al mese per anno (una per attività), importi che crescono con gli anni; il mese in corso è parziale
  for (const a of [anno - 2, anno - 1, anno]) {
    let n = await maxNum(a, 'fattura');
    for (let m = 1; m <= (a === anno ? mese : 12); m++) {
      for (let k = 0; k < 3; k++) {
        n++;
        if (a === anno && n === 12) n++; // un numero saltato: compare come buco di numerazione
        const base = 500 + (a - (anno - 2)) * 220 + m * 35 + k * 160 + ((m * 7 + k * 3) % 5) * 60;
        await inserisci(`demo|f|${a}|${n}`, 'fattura', a, n, attivita[k]!, 'consegnato', k === 1 ? 'gocardless' : 'stripe', base, `${a}-${String(m).padStart(2, '0')}-${8 + k * 6}T10:00:00Z`, null);
      }
    }
    await admin.query(`INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1,'fattura',$2) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = GREATEST(contatori.ultimo, EXCLUDED.ultimo)`, [a, n]);
  }
  // proforme: una fatturata, una da fatturare da 45 giorni, una da 70 giorni, una riservata da 3 giorni e mai completata
  let p = await maxNum(anno, 'proforma');
  const giorniFa = (g: number) => new Date(oggi.getTime() - g * 86_400_000).toISOString();
  await inserisci('demo|p|fatturata', 'proforma', anno, ++p, RETI, 'creato', 'clickup', 900, giorniFa(60), 'demo-task-fatturata');
  await inserisci('demo|p|da-fatturare-1', 'proforma', anno, ++p, VISUAL, 'creato', 'clickup', 1400, giorniFa(45), null);
  await inserisci('demo|p|da-fatturare-2', 'proforma', anno, ++p, HEYCIAR, 'inviato_sdi', 'dashboard', 480, giorniFa(70));
  await inserisci('demo|p|bloccata', 'proforma', anno, ++p, RETI, 'riservato', 'clickup', 300, giorniFa(3), null);
  await admin.query(`INSERT INTO contatori (anno, tipo, ultimo) VALUES ($1,'proforma',$2) ON CONFLICT (anno, tipo) DO UPDATE SET ultimo = GREATEST(contatori.ultimo, EXCLUDED.ultimo)`, [anno, p]);
  // fatture da altre fonti (incasso non tracciato) e quella nata dalla proforma "fatturata"
  let f = await maxNum(anno, 'fattura');
  await inserisci('demo|f|da-proforma', 'fattura', anno, ++f, RETI, 'creato', 'clickup', 900, giorniFa(50), 'demo-task-fatturata');
  await inserisci('demo|f|manuale-1', 'fattura', anno, ++f, VISUAL, 'creato', 'clickup', 650, giorniFa(12), null);
  await inserisci('demo|f|manuale-2', 'fattura', anno, ++f, HEYCIAR, 'creato', 'dashboard', 220, giorniFa(5));
  await admin.query(`UPDATE contatori SET ultimo = GREATEST(ultimo, $2) WHERE anno = $1 AND tipo = 'fattura'`, [anno, f]);
  await admin.query(`INSERT INTO eventi_ricevuti (fonte, evento_id, ricevuto_il, elaborato, raw) VALUES ('stripe','evt_demo_fermo', now() - interval '3 hours', false, '{}') ON CONFLICT DO NOTHING`);
  await inserisci('demo|marcatore', 'proforma', anno - 3, 1, HEYCIAR, 'annullato', 'clickup', 0, `${anno - 3}-01-01T10:00:00Z`);
  return true;
}

// ------------------------------------------------------------------ avvio
const seminato = await datiDiEsempio();
const seminatoHome = await datiCruscotto();
// ClickUp vero in sola lettura (#148): stesso client della produzione (quota 40/min, raffica 20) con `soloLettura`; Brevo e Gotenberg finti, nessun lavoro periodico.
const clickupVero =
  CLICKUP_VERO && cfg.clickup
    ? creaClickUp({ token: cfg.clickup.token, apiUrl: cfg.clickup.apiUrl, rpm: cfg.clickup.rpm, raffica: cfg.clickup.raffica, campi: cfg.clickup.campi, soloLettura: true })
    : undefined;
if (CLICKUP_VERO && !clickupVero) throw new Error('configurazione ClickUp non caricata');
const pdfFinto: typeof fetch = async () => new Response(Buffer.from('%PDF-1.4\n% pdf finto del portale locale\n'), { status: 200, headers: { 'content-type': 'application/pdf' } });
// Lista dei progetti proforme (#149): in locale la scelta sta nelle impostazioni del DB (non più nell'ambiente) e il proxy blocca il Salva. Con ClickUp vero si semina
// la lista reale di visual una sola volta (se nessuna scelta è già salvata); poi le liste si compongono come all'avvio del servizio.
if (CLICKUP_VERO) {
  await admin.query(
    `INSERT INTO impostazioni (chiave, valore, aggiornato_da)
     SELECT $1, $2::jsonb, 'u:locale' WHERE NOT EXISTS (SELECT 1 FROM impostazioni WHERE chiave LIKE 'proforme.lista:%')`,
    [chiaveLista(ID_REALI.proformeSpazio), JSON.stringify({ lista: ID_REALI.proformeLista })],
  );
  cfg.proforme.liste = (await componiListe(pool)).liste;
}
const { app } = await costruisci({
  pool,
  cfg,
  logger: { level: 'info' },
  ...(clickupVero ? { clickup: clickupVero, dashboard: { gotenbergFetch: pdfFinto, email: creaClienteEmailFinto() } } : {}),
});
await app.listen({ host: '127.0.0.1', port: PORTA_APP });

const business = RUOLO === 'owner' ? null : RUOLO === 'assistenza' ? [HEYCIAR, RETI] : [HEYCIAR, RETI, VISUAL];
// Il portale locale è in http (127.0.0.1): nome semplice del cookie; lo stesso codice del servizio sceglie il nome giusto (con https `__Host-`).
const sessione = () => `${nomeCookie(COOKIE_SESSIONE, URL_PORTALE.startsWith('https://'))}=${firma({ sub: RUOLO, nome: `Demo ${RUOLO}`, email: `${RUOLO}@locale`, ruoli: [RUOLO], business, exp: Math.floor(Date.now() / 1000) + 8 * 3600 }, SEGRETO)}`;
const proxy = http.createServer((req, res) => {
  // Con ClickUp vero: lista bianca delle sole richieste non di lettura che non toccano ClickUp né i numeri; tutto il resto 403 prima di arrivare al servizio.
  if (CLICKUP_VERO && !decidiRichiesta(req.method, req.url).ammessa) {
    req.resume();
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ errore: 'locale_sola_lettura' }));
    return;
  }
  const r = http.request({ host: '127.0.0.1', port: PORTA_APP, path: req.url, method: req.method, headers: { ...req.headers, cookie: sessione(), host: `127.0.0.1:${PORTA_APP}`, ...(req.headers.origin ? { origin: URL_PORTALE } : {}) } }, (u) => {
    res.writeHead(u.statusCode ?? 502, u.headers);
    u.pipe(res);
  });
  r.on('error', () => {
    res.writeHead(502);
    res.end('servizio non raggiungibile');
  });
  req.pipe(r);
});
proxy.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `La porta ${PORTA_PORTALE} è già occupata da un altro programma: chiudilo o cambia PORTA_PORTALE in scripts/locale/portale-locale.ts` : e.message);
  process.exit(1);
});
proxy.listen(PORTA_PORTALE, '127.0.0.1', () => {
  console.log('\n──────────────────────────────────────────────');
  console.log(` Portale locale pronto: ${URL_PORTALE}/dashboard`);
  if (CLICKUP_VERO) console.log(' ClickUp VERO in SOLA LETTURA: ogni scrittura è bloccata (403 locale_sola_lettura); nessuno scanner; Brevo e Gotenberg finti; Fatturazione, Oggi e Report sui dati demo.');
  console.log(` Ruolo: ${RUOLO}${business ? ` (attività: ${business.join(', ')})` : ' (tutte le attività)'}`);
  console.log(seminato ? ' Dati di esempio inseriti nel DB locale (prima volta).' : ' DB locale già popolato: dati di prima conservati.');
  if (seminatoHome) console.log(' Aggiunti i dati di prova per la home (fatture di tre anni, proforme da fatturare, buco di numerazione...).');
  console.log(` Servizio: http://127.0.0.1:${PORTA_APP} · Postgres locale: 127.0.0.1:${PG_PORTA}`);
  console.log(' Ctrl+C per fermare. Per un altro ruolo: riavvia con owner, amministrazione o assistenza.');
  console.log('──────────────────────────────────────────────\n');
});

async function ferma() {
  proxy.close();
  await app.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  await admin.end().catch(() => undefined);
  process.exit(0);
}
process.on('SIGINT', () => void ferma());
process.on('SIGTERM', () => void ferma());

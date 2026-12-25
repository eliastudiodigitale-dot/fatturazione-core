// Impostazioni > Fatturazione (P2, #104, #105): dati dello studio e logo. Validazioni pure, store e API del portale (solo owner, CSRF, accesso recente,
// registro senza valori, nessun riavvio del servizio). Postgres reale (Docker di prova). Tutti i dati sono FINTI.
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalogoVariabili } from '../src/config-store.js';
import { firma } from '../src/dashboard-auth.js';
import { htmlProforma } from '../src/proforma-html.js';
import { CAMPI_STUDIO, CAMPI_STUDIO_OBBLIGATORI, ErroreStudio, LOGO_MAX_BYTE, ibanValido, leggiStudio, validaDatiStudio, validaLogo } from '../src/studio.js';
import { admin, cfgTest, costruisci, logCatturato, poolApp, svuota } from './helpers.js';

const pool = poolApp();
afterAll(async () => {
  await pool.end();
  await admin.end();
});
beforeEach(svuota);

const URL_BASE = 'https://gestione.example.org';
const SEGRETO = 's'.repeat(40);
const ENV = {
  KEYCLOAK_ISSUER: 'https://kc.example.org/realms/business',
  KEYCLOAK_CLIENT_ID: 'gestione',
  KEYCLOAK_CLIENT_SECRET: 'segreto-keycloak-di-prova',
  DASHBOARD_SESSION_SECRET: SEGRETO,
  DASHBOARD_URL_BASE: URL_BASE,
};
type Ruolo = 'owner' | 'amministrazione' | 'assistenza';
const cookie = (ruoli: Ruolo[], accesso = 30) => {
  const adesso = Math.floor(Date.now() / 1000);
  return { cookie: `__Host-dash_sess=${firma({ sub: 'sub-owner-1', nome: 'Elia Prova', email: 'elia@example.org', ruoli, business: ruoli.includes('owner') ? null : ['1201170000006998'], exp: adesso + 3600, auth_time: adesso - accesso }, SEGRETO)}` };
};
const OWNER = { ...cookie(['owner']), 'x-richiesta': 'portale', origin: URL_BASE };
const P = '/dashboard/api/impostazioni/studio';

// Dati finti ma validi (P.IVA con cifra di controllo, IBAN di esempio con mod 97 corretto).
const DATI = {
  ragione_sociale: 'Studio Prova & Figli',
  partita_iva: '12345678903',
  codice_fiscale: 'RSSMRA80A01H501U',
  indirizzo: 'Via Prova 1, 00100 Roma (RM)',
  citta: 'Roma',
  telefono: '+39 06 1234 5678',
  email: 'amministrazione@studio-prova.example',
  pec: 'studio@pec.studio-prova.example',
  iban: 'IT60X0542811101000000123456',
  testo_fiscale: 'Testo fiscale di prova.',
};
const PNG = (extra = 'x'.repeat(40)) => `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(extra)]).toString('base64')}`;
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jfif-di-prova')]).toString('base64')}`;
const WEBP = `data:image/webp;base64,${Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 ')]).toString('base64')}`;

async function portale(o: { vari?: Parameters<typeof costruisci>[0]['variabili']; logger?: unknown } = {}) {
  await admin.query(`INSERT INTO utenti_dashboard (sub, ruoli) VALUES ('sub-owner-1', '{owner}') ON CONFLICT (sub) DO NOTHING`);
  return costruisci({ pool, cfg: cfgTest(ENV), logger: o.logger, variabili: o.vari });
}

describe('validazioni', () => {
  it('IBAN: cifra di controllo mod 97 e lunghezza italiana', () => {
    expect(ibanValido('IT60X0542811101000000123456')).toBe(true);
    expect(ibanValido('IT60X0542811101000000123457')).toBe(false); // cifra cambiata
    expect(ibanValido('IT60X054281110100000012345')).toBe(false); // corto per l'Italia
    expect(ibanValido('DE89370400440532013000')).toBe(true);
    expect(ibanValido('it60x0542811101000000123456')).toBe(false); // qui si valida già normalizzato (maiuscolo, senza spazi)
    expect(ibanValido('')).toBe(false);
  });
  it('dati validi: normalizzati; vuoti tolti; IBAN senza spazi e maiuscolo; P.IVA senza IT', () => {
    const v = validaDatiStudio({ ...DATI, iban: 'it60 X054 2811 1010 0000 0123 456', partita_iva: 'IT 12345678903', telefono: '', pec: '   ' });
    expect(v.iban).toBe('IT60X0542811101000000123456');
    expect(v.partita_iva).toBe('12345678903');
    expect(v).not.toHaveProperty('telefono');
    expect(v).not.toHaveProperty('pec');
    expect(v.ragione_sociale).toBe('Studio Prova & Figli');
  });
  it('errori: uno per campo, mai il valore ricevuto', () => {
    const grezzi = { ...DATI, partita_iva: '12345678900', iban: 'IT60X0542811101000000123457', email: 'non-una-email', codice_fiscale: 'corto', ragione_sociale: 'x'.repeat(121), citta: 'Ro\u0007ma', telefono: 'abc' };
    try {
      validaDatiStudio(grezzi);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ErroreStudio);
      const campi = (e as ErroreStudio).campi;
      expect(Object.keys(campi).sort()).toEqual(['citta', 'codice_fiscale', 'email', 'iban', 'partita_iva', 'ragione_sociale', 'telefono']);
      const tutto = JSON.stringify(campi);
      for (const v of ['12345678900', 'IT60X0542811101000000123457', 'non-una-email', 'corto', 'abc']) expect(tutto).not.toContain(v);
    }
  });
  it('catalogo chiuso: un campo sconosciuto o non testuale è un errore', () => {
    expect(() => validaDatiStudio({ ...DATI, altro: 'x' })).toThrow(ErroreStudio);
    expect(() => validaDatiStudio({ ...DATI, citta: 5 })).toThrow(ErroreStudio);
  });
  it('logo: PNG, JPEG e WebP col magic number giusto; SVG, tipo falso, base64 sporco e immagini troppo grandi rifiutati', () => {
    for (const ok of [PNG(), JPEG, WEBP]) expect(validaLogo(ok)).toBe(ok);
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>').toString('base64')}`;
    expect(() => validaLogo(svg)).toThrow(/SVG non ammesso/);
    expect(() => validaLogo(`data:image/png;base64,${Buffer.from('<svg></svg> non è un png').toString('base64')}`)).toThrow(/non corrisponde/); // SVG con tipo PNG
    expect(() => validaLogo(JPEG.replace('image/jpeg', 'image/png'))).toThrow(/non corrisponde/);
    expect(() => validaLogo('data:image/png;base64,@@@@')).toThrow(/PNG, JPEG o WebP/);
    expect(() => validaLogo('https://example.org/logo.png')).toThrow(ErroreStudio);
    expect(() => validaLogo('')).toThrow(ErroreStudio);
    expect(() => validaLogo(PNG('y'.repeat(LOGO_MAX_BYTE)))).toThrow(/troppo grande/);
    expect(validaLogo(PNG('y'.repeat(LOGO_MAX_BYTE - 8)))).toContain('data:image/png');
    // base64 non canonico (resto con bit non azzerati): rifiutato
    expect(() => validaLogo('data:image/png;base64,iVBORw0KGgp=')).toThrow(ErroreStudio);
  });
  it('i campi obbligatori sono quelli che servono al documento; telefono, email e PEC no', () => {
    expect([...CAMPI_STUDIO_OBBLIGATORI].sort()).toEqual(['citta', 'codice_fiscale', 'iban', 'indirizzo', 'partita_iva', 'ragione_sociale', 'testo_fiscale']);
    expect(CAMPI_STUDIO).toHaveLength(10);
  });
  it('non fa parte delle Variabili: nessuna voce studio.* nel catalogo, e la rotta delle Variabili non la ammette', async () => {
    expect(catalogoVariabili().some((v) => v.chiave.startsWith('studio'))).toBe(false);
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: '/dashboard/api/impostazioni/variabili/studio.dati', headers: OWNER, payload: { valore: 'x' } });
    expect(r.statusCode).toBe(400);
    await app.close();
  });
});

describe('testo fiscale su più righe', () => {
  // Il testo così come è stato incollato dal portale: apostrofo tipografico e un a capo in mezzo alla frase.
  const TESTO =
    'Operazione effettuata ai sensi dell’art. 1, co. 54-89 della L. 190/2014 non soggetta ad IVA - Regime forfettario. Prestazione non soggetta a ritenuta\nd’acconto ai sensi del co. 67, art. 1 L. 190/2014.';

  it('si salva e si rilegge identico; \\r\\n vale un a capo', async () => {
    const { app } = await portale();
    for (const inviato of [TESTO, TESTO.replace('\n', '\r\n')]) {
      const r = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ...DATI, testo_fiscale: inviato } } });
      expect(r.statusCode).toBe(200);
      expect(r.json().dati.testo_fiscale).toBe(TESTO);
    }
    expect((await leggiStudio(pool)).dati.testo_fiscale).toBe(TESTO);
    await app.close();
  });

  it('virgolette tipografiche, trattini lunghi, accenti ed euro ammessi in tutti i campi di testo libero', () => {
    const t = '“Studio” ‘però’ – — € àèéìòù';
    for (const campo of ['ragione_sociale', 'indirizzo', 'citta', 'testo_fiscale'] as const) expect(validaDatiStudio({ [campo]: t })[campo]).toBe(t);
  });

  it('i caratteri di controllo restano rifiutati, anche nel testo lungo', () => {
    for (const c of ['\u0000', '\u0007', '\t', '\r', '\u007f', '\u0085', '\u2028', '\u2029']) {
      expect(() => validaDatiStudio({ testo_fiscale: `a${c}b` }), c.codePointAt(0)!.toString(16)).toThrow(ErroreStudio);
      expect(() => validaDatiStudio({ indirizzo: `a${c}b` }), c.codePointAt(0)!.toString(16)).toThrow(ErroreStudio);
    }
  });

  it('invisibili e direzione del testo si tolgono in silenzio; un campo fatto solo di questi è vuoto', () => {
    for (const c of ['\u00ad', '\u200b', '\u200e', '\u202e', '\u2066', '\ufeff']) {
      expect(validaDatiStudio({ testo_fiscale: `a${c}b`, indirizzo: `a${c}b`, iban: `IT60X05428111010000001${c}23456` })).toEqual({ testo_fiscale: 'ab', indirizzo: 'ab', iban: DATI.iban });
      expect(validaDatiStudio({ citta: `${c}${c}` })).toEqual({});
    }
  });

  it('un valore già salvato con caratteri invisibili resta valido e completo; il salvataggio successivo lo ripulisce', async () => {
    const vecchi = { ...DATI, ragione_sociale: 'Studio\u00ad Prova', testo_fiscale: 'Testo\u200b fiscale' };
    await admin.query(`INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ('studio.dati', $1::jsonb, 'u:prima')`, [JSON.stringify(vecchi)]);
    const { app } = await portale();
    const letto = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json();
    expect(letto).toMatchObject({ completo: true, mancanti: [], dati: vecchi });
    // Il modulo rimanda ciò che ha letto.
    const r = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: letto.dati } });
    expect(r.statusCode).toBe(200);
    expect(r.json().cambiati).toEqual(['ragione_sociale', 'testo_fiscale']);
    expect((await admin.query(`SELECT valore FROM impostazioni WHERE chiave = 'studio.dati'`)).rows[0].valore).toEqual({ ...DATI, ragione_sociale: 'Studio Prova', testo_fiscale: 'Testo fiscale' });
    await app.close();
  });

  it('i campi di una riga restano come prima: a capo in mezzo rifiutato, ai bordi tolto', () => {
    for (const campo of CAMPI_STUDIO.filter((k) => k !== 'testo_fiscale')) {
      expect(validaDatiStudio({ [campo]: `${DATI[campo]}\r\n  ` })[campo], campo).toBe(validaDatiStudio({ [campo]: DATI[campo] })[campo]);
      expect(() => validaDatiStudio({ [campo]: `${DATI[campo].slice(0, 3)}\n${DATI[campo].slice(3)}` }), campo).toThrow(ErroreStudio);
    }
    // Il limite di lunghezza vale anche con gli a capo.
    expect(() => validaDatiStudio({ testo_fiscale: 'a\n'.repeat(300) + 'aa' })).toThrow(ErroreStudio);
    expect(validaDatiStudio({ testo_fiscale: 'a\n'.repeat(300) }).testo_fiscale).toHaveLength(599);
  });

  it('nel documento va a capo e l’HTML resta testo', () => {
    const h = htmlProforma({
      studio: { ...DATI, testo_fiscale: `${TESTO}\n<img src=x onerror=alert(1)>` },
      logo: null,
      cliente: { ragioneSociale: 'Cliente di prova', indirizzo: '', partitaIva: '', codiceFiscale: '', email: '', pec: '', sdi: '' },
      righe: [],
      totali: { imponibile: 0, spese: 0, sconto: 0, totale: 0 },
      numero: 'B1',
      anteprima: true,
      data: new Date('2000-01-01T12:00:00Z'),
    } as unknown as Parameters<typeof htmlProforma>[0]);
    expect(h).toContain('.fiscale { white-space:pre-line; }');
    expect(h).toContain('<div class="fiscale">Operazione effettuata ai sensi dell’art. 1');
    expect(h).toContain('a ritenuta\nd’acconto');
    expect(h).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(h).not.toContain('<img src=x');
  });
});

describe('API: permessi, CSRF e accesso recente', () => {
  it('senza sessione 401; amministrazione e assistenza 403 (solo owner) su lettura e scritture; owner 200', async () => {
    const { app } = await portale();
    const s = { 'x-richiesta': 'portale', origin: URL_BASE };
    expect((await app.inject({ method: 'GET', url: P })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: P, headers: s, payload: { dati: DATI } })).statusCode).toBe(401);
    for (const ruolo of ['amministrazione', 'assistenza'] as const) {
      const h = { ...cookie([ruolo]), ...s };
      expect((await app.inject({ method: 'GET', url: P, headers: h })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PUT', url: P, headers: h, payload: { dati: DATI } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PUT', url: `${P}/logo`, headers: h, payload: { immagine: PNG() } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'DELETE', url: `${P}/logo`, headers: h })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'GET', url: P, headers: OWNER })).statusCode).toBe(200);
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave LIKE 'studio.%'`)).rows[0].n).toBe(0);
    await app.close();
  });
  it('la scrittura senza protezione CSRF è rifiutata', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: P, headers: cookie(['owner']), payload: { dati: DATI } });
    expect(r.statusCode).toBe(403);
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave LIKE 'studio.%'`)).rows[0].n).toBe(0);
    await app.close();
  });
  it('OTP non recente (oltre 5 minuti, #112 e #118): 401 otp_richiesto su dati, logo e rimozione; la validazione viene prima (400 senza rifare il login)', async () => {
    const { app } = await portale();
    // 10 minuti: prima della #112 bastava (finestra di 15), ora no. 3600 secondi: come prima.
    for (const eta of [600, 3600]) {
      const vecchio = { ...cookie(['owner'], eta), 'x-richiesta': 'portale', origin: URL_BASE };
      for (const r of [
        await app.inject({ method: 'PUT', url: P, headers: vecchio, payload: { dati: DATI } }),
        await app.inject({ method: 'PUT', url: `${P}/logo`, headers: vecchio, payload: { immagine: PNG() } }),
        await app.inject({ method: 'DELETE', url: `${P}/logo`, headers: vecchio }),
      ]) {
        expect(r.statusCode).toBe(401);
        expect(r.json()).toMatchObject({ rifai_login: true, otp_richiesto: true, codice: 'otp_richiesto' });
      }
    }
    const vecchio = { ...cookie(['owner'], 3600), 'x-richiesta': 'portale', origin: URL_BASE };
    expect((await app.inject({ method: 'PUT', url: P, headers: vecchio, payload: { dati: { ...DATI, iban: 'sbagliato' } } })).statusCode).toBe(400);
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave LIKE 'studio.%'`)).rows[0].n).toBe(0);
    expect((await admin.query(`SELECT count(*)::int AS n FROM audit_log WHERE azione LIKE 'studio.%'`)).rows[0].n).toBe(0);
    // 4 minuti fa: l'OTP vale ancora, il salvataggio passa
    const recente = { ...cookie(['owner'], 240), 'x-richiesta': 'portale', origin: URL_BASE };
    expect((await app.inject({ method: 'PUT', url: P, headers: recente, payload: { dati: DATI } })).statusCode).toBe(200);
    await app.close();
  });
});

describe('API: dati dello studio', () => {
  it('stato iniziale: non compilato, con i campi obbligatori elencati; nessun logo', async () => {
    const { app } = await portale();
    const r = (await app.inject({ method: 'GET', url: P, headers: OWNER })).json();
    expect(r).toMatchObject({ dati: {}, completo: false, logo: { presente: false } });
    expect(r.mancanti).toEqual(['ragione_sociale', 'partita_iva', 'codice_fiscale', 'indirizzo', 'citta', 'iban', 'testo_fiscale']);
    expect(r.campi.map((c: { chiave: string }) => c.chiave)).toEqual([...CAMPI_STUDIO]);
    expect(r.campi.find((c: { chiave: string }) => c.chiave === 'iban')).toMatchObject({ obbligatorio: true, lunghezza_max: 40 });
    await app.close();
  });
  it('salva in chiaro nel DB (#104), risponde con lo stato aggiornato e scrive il registro con i soli nomi dei campi', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: DATI } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ completo: true, mancanti: [], dati: { iban: DATI.iban, citta: 'Roma' }, aggiornato_da: 'sub-owner-1' });
    expect(r.json().cambiati).toEqual([...CAMPI_STUDIO]);
    const riga = (await admin.query(`SELECT valore, aggiornato_da FROM impostazioni WHERE chiave = 'studio.dati'`)).rows[0];
    expect(riga.valore).toEqual(DATI); // IBAN compreso, in chiaro
    expect(riga.aggiornato_da).toBe('u:sub-owner-1');
    const audit = (await admin.query(`SELECT chi, ruolo, azione, oggetto, dettagli FROM audit_log WHERE azione LIKE 'studio.%'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ chi: 'sub-owner-1', ruolo: 'owner', azione: 'studio.modificato', oggetto: 'studio.dati', dettagli: { campi: [...CAMPI_STUDIO] } });
    const tutto = JSON.stringify(audit);
    for (const v of Object.values(DATI)) expect(tutto).not.toContain(v);
    await app.close();
  });
  it('seconda scrittura: nel registro solo i campi cambiati; nessun cambiamento = nessuna riga di registro', async () => {
    const { app } = await portale();
    await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: DATI } });
    const b = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ...DATI, citta: 'Milano', pec: '' } } });
    expect(b.json().cambiati).toEqual(['citta', 'pec']);
    expect(b.json().dati).not.toHaveProperty('pec');
    const c = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ...DATI, citta: 'Milano', pec: '' } } });
    expect(c.json().cambiati).toEqual([]);
    const audit = (await admin.query(`SELECT dettagli FROM audit_log WHERE azione = 'studio.modificato' ORDER BY id`)).rows;
    expect(audit.map((x) => x.dettagli.campi)).toEqual([[...CAMPI_STUDIO], ['citta', 'pec']]);
    await app.close();
  });
  it('dati incompleti si possono salvare (lavoro a metà): lo stato dice cosa manca', async () => {
    const { app } = await portale();
    const r = (await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ragione_sociale: 'Solo Nome', email: 'a@studio-prova.example' } } })).json();
    expect(r.completo).toBe(false);
    expect(r.mancanti).toEqual(['partita_iva', 'codice_fiscale', 'indirizzo', 'citta', 'iban', 'testo_fiscale']);
    await app.close();
  });
  it('valori non validi: 400 con un messaggio per campo e senza i valori; niente scritto', async () => {
    const { app } = await portale();
    const r = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ...DATI, iban: 'IT00SBAGLIATO', partita_iva: '11111111111' } } });
    expect(r.statusCode).toBe(400);
    expect(Object.keys(r.json().campi).sort()).toEqual(['iban', 'partita_iva']);
    expect(r.body).not.toContain('IT00SBAGLIATO');
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave = 'studio.dati'`)).rows[0].n).toBe(0);
    const estraneo = await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: { ...DATI, altro: 'x' } } });
    expect(estraneo.statusCode).toBe(400);
    expect(estraneo.json().campi).toHaveProperty('altro');
    await app.close();
  });
  it('nessun riavvio del servizio dopo Salva, dopo il caricamento e dopo la rimozione del logo', async () => {
    const richiedi = vi.fn((_c: string) => Promise.resolve());
    const riavvio = { richiedi, stato: () => ({ avvio_id: 'p1', avviato_il: '2026-12-12T08:00:00.000Z', riavvio_in_attesa: false }) };
    const { app } = await portale({ vari: { riavvio } });
    expect((await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: DATI } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: PNG() } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: `${P}/logo`, headers: OWNER })).statusCode).toBe(200);
    expect(richiedi).not.toHaveBeenCalled();
    await app.close();
  });
  it('log: solo il fatto e i nomi dei campi, mai i valori', async () => {
    const { logger, righe } = logCatturato();
    const { app } = await portale({ logger });
    await app.inject({ method: 'PUT', url: P, headers: OWNER, payload: { dati: DATI } });
    await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: PNG() } });
    const log = righe.join('');
    for (const v of [...Object.values(DATI), PNG()]) expect(log).not.toContain(v);
    expect(log).toContain('dati.modificati');
    await app.close();
  });
});

describe('API: logo', () => {
  it('PNG, JPEG e WebP validi: salvati nel DB come data URI, restituiti per l’anteprima; registro con i soli byte', async () => {
    const { app } = await portale();
    for (const ok of [PNG(), JPEG, WEBP]) {
      const r = await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: ok } });
      expect(r.statusCode).toBe(200);
      expect(r.json().logo).toEqual({ presente: true, data_uri: ok });
    }
    const audit = (await admin.query(`SELECT azione, dettagli FROM audit_log WHERE azione LIKE 'studio.logo%' ORDER BY id`)).rows;
    expect(audit).toHaveLength(3);
    expect(audit[0]).toMatchObject({ azione: 'studio.logo_modificato', dettagli: { byte: expect.any(Number) } });
    expect(JSON.stringify(audit)).not.toContain('base64');
    expect((await app.inject({ method: 'GET', url: P, headers: OWNER })).json().logo.data_uri).toBe(WEBP);
    await app.close();
  });
  it('SVG, tipo falso, file troppo grande e corpo oltre il limite: 400, niente scritto', async () => {
    const { app } = await portale();
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
    const casi: [string, RegExp][] = [
      [svg, /SVG non ammesso/],
      [`data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`, /non corrisponde/],
      [PNG('z'.repeat(LOGO_MAX_BYTE)), /troppo grande/],
    ];
    for (const [immagine, atteso] of casi) {
      const r = await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine } });
      expect(r.statusCode).toBe(400);
      expect(r.json().campi.logo).toMatch(atteso);
    }
    expect((await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: `data:image/png;base64,${'A'.repeat(31000)}` } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: 'https://example.org/logo.png' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: {} })).statusCode).toBe(400);
    expect((await admin.query(`SELECT count(*)::int AS n FROM impostazioni WHERE chiave = 'studio.logo'`)).rows[0].n).toBe(0);
    await app.close();
  });
  it('rimuovere il logo: lo stato torna "non presente" (nel DB un JSON null, l’app non ha DELETE)', async () => {
    const { app } = await portale();
    await app.inject({ method: 'PUT', url: `${P}/logo`, headers: OWNER, payload: { immagine: PNG() } });
    const r = await app.inject({ method: 'DELETE', url: `${P}/logo`, headers: OWNER });
    expect(r.json().logo).toEqual({ presente: false });
    expect((await admin.query(`SELECT valore FROM impostazioni WHERE chiave = 'studio.logo'`)).rows[0].valore).toBeNull();
    expect((await admin.query(`SELECT azione FROM audit_log WHERE azione = 'studio.logo_tolto'`)).rows).toHaveLength(1);
    await app.close();
  });
  it('un logo non valido scritto fuori dal portale non esce mai: la lettura lo scarta', async () => {
    await admin.query(`INSERT INTO impostazioni (chiave, valore) VALUES ('studio.logo', to_jsonb($1::text)), ('studio.dati', '{"ragione_sociale":"Prova","iban":"non valido","altro":"x"}'::jsonb)`, [`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`]);
    const s = await leggiStudio(pool);
    expect(s.logo).toBeNull();
    expect(s.dati).toEqual({ ragione_sociale: 'Prova' }); // l'IBAN non valido e il campo estraneo si scartano
    expect(s.completo).toBe(false);
  });
});

// Rotazione della chiave principale di cifratura dal portale (#157.5, #161, #58 D8).
// Il servizio non può scrivere sul cluster (#54.1): la chiave nuova la aggiunge Elia al file montato (anello con più kid, src/chiave-file.ts). Dal portale
// (solo owner, OTP recente) si ATTIVA il kid nuovo: da quel momento i valori nuovi si cifrano con la chiave nuova e una ri-cifratura in background, a lotti,
// converte i valori già salvati (tabella segreti). La vecchia chiave si toglie dal file solo dopo la ri-cifratura completa.
// Il kid attivo scelto dal portale sta in `impostazioni` (chiave cifratura.kid_attivo): vale se è tra le chiavi del file, altrimenti vale quello del file.
// Regole: nessun valore, chiave o testo cifrato nei log, nell'audit, negli avvisi o nelle risposte (solo numeri di kid e conteggi). Idempotente: un valore già
// col kid giusto non si tocca; dopo un riavvio la ri-cifratura riprende da ciò che resta. Un valore con un kid di cui manca la chiave non si tocca: avviso critico.
import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { scriviAudit } from './audit.js';
import type { CifraturaRotabile } from './cifratura.js';
import { leggiFileChiavi } from './chiave-file.js';
import type { LavoriInVolo } from './ciclo-vita.js';
import { analizzaCifratura } from './config.js';
import { inTransazione } from './db.js';
import { CHIAVE_CONFIGURATO_DAL, ERRORI_CATENA } from './export-registro.js';
import type { Notificatore } from './notifiche.js';

type Log = Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;

/** Impostazione (tabella impostazioni) con il kid attivo scelto dal portale. Fuori dal catalogo delle Variabili: non è modificabile da lì. */
export const CHIAVE_KID_ATTIVO = 'cifratura.kid_attivo';
const PREFISSO_SCRITTURA = 'u:';
const LOTTO = 50;

export class ErroreRotazione extends Error {
  constructor(
    readonly codice: 400 | 409 | 503,
    messaggio: string,
  ) {
    super(messaggio);
    this.name = 'ErroreRotazione';
  }
}

export type StatoRicifratura = 'ferma' | 'in_corso' | 'finita' | 'errore';
export interface EsitoRicifratura {
  stato: StatoRicifratura;
  /** Kid di destinazione. */
  kid: number | null;
  fatti: number;
  da_fare: number;
  /** Valori non toccati: chiave del loro kid assente, oppure riscritti da qualcun altro mentre la ri-cifratura girava. */
  saltati: number;
  errori: number;
  iniziata_il: string | null;
  finita_il: string | null;
}

export interface StatoRotazione {
  kid_disponibili: number[];
  kid_attivo: number;
  /** Il kid attivo scritto nel file (vale se il portale non ne ha scelto uno). */
  kid_attivo_file: number;
  /** true = il kid attivo in uso è quello scelto dal portale. */
  scelto_dal_portale: boolean;
  valori_per_kid: { kid: number; valori: number; chiave_presente: boolean; serve_export_fino_al?: string }[];
  /** Valori con un kid diverso dall'attivo (da ri-cifrare). */
  da_ri_cifrare: number;
  /** Kid con valori nel DB ma senza chiave nel file: gravissimo, da risolvere subito. */
  kid_senza_chiave: number[];
  /** Kid noti, non attivi, senza più valori e non più necessari per i file su B2: si possono togliere dal file. */
  kid_non_piu_usati: number[];
  /** Kid non attivi che vanno tenuti nel file perché cifrano file dell'archivio su B2 ancora conservati (#161, Object Lock). */
  kid_trattenuti_export: { kid: number; fino_al: string }[];
  /** true = non si sa quali chiavi servano per i file su B2: nessuna va tolta. */
  kid_export_incerto: boolean;
  ricifratura: EsitoRicifratura;
}

export interface Attore {
  chi: string;
  ruolo: string;
  rete: string | null;
}

export interface OpzioniRotazione {
  pool: pg.Pool;
  cifratura: CifraturaRotabile;
  /** Kid attivo scritto nel file, per mostrarlo. */
  kidFile: number;
  /** Percorso del file delle chiavi: se c'è, le chiavi nuove aggiunte al file si rileggono senza riavvio. */
  fileChiavi?: string;
  lavori?: LavoriInVolo;
  notif: Notificatore;
  log: Log;
  /** Dopo un cambio di kid: svuota le cache che dipendono dal kid attivo (ConfigStore). */
  invalida?: () => void;
  /** Valori per lotto (prove). */
  lotto?: number;
  /** Prove. */
  ora?: () => Date;
}

// Stato dell'export su B2: serve a non dichiarare libera una chiave ancora necessaria.
/** Un kid usato per l'export resta necessario 12 mesi (Object Lock su B2, #156) più questo margine. */
export const MESI_EXPORT = 12;
export const MARGINE_EXPORT_GIORNI = 7;
export function scadenzaChiaveExport(ultimoFile: Date): Date {
  const d = new Date(ultimoFile);
  d.setUTCMonth(d.getUTCMonth() + MESI_EXPORT);
  d.setUTCDate(d.getUTCDate() + MARGINE_EXPORT_GIORNI);
  return d;
}

export interface RotazioneChiave {
  /** All'avvio: applica il kid scelto dal portale, controlla i kid del DB e riprende una ri-cifratura rimasta a metà. Non lancia mai. */
  avvia(): Promise<void>;
  stato(): Promise<StatoRotazione>;
  /** Attiva il kid e avvia la ri-cifratura in background. Lancia ErroreRotazione (400 kid sconosciuto, 409 già in corso o niente da fare). */
  attiva(kid: number, attore: Attore): Promise<StatoRotazione>;
  /** Rilegge il file e aggiunge le chiavi nuove; restituisce i kid aggiunti. Non lancia: un file illeggibile si segnala nel log. */
  ricarica(): number[];
  /** Ferma la ri-cifratura dopo il lotto in corso (arresto del servizio): riprende al prossimo avvio. */
  ferma(): void;
  /** Prove: aspetta la fine della ri-cifratura in corso. */
  attendi(): Promise<void>;
}

const SENZA_ESITO: EsitoRicifratura = { stato: 'ferma', kid: null, fatti: 0, da_fare: 0, saltati: 0, errori: 0, iniziata_il: null, finita_il: null };

export function creaRotazioneChiave(o: OpzioniRotazione): RotazioneChiave {
  const { pool, cifratura: cif, log } = o;
  const lotto = o.lotto ?? LOTTO;
  let esito: EsitoRicifratura = { ...SENZA_ESITO };
  let kidPortale: number | undefined;
  let fermata = false;
  /** true tra l'inizio di attiva() e l'avvio della ri-cifratura: due richieste insieme non partono entrambe. */
  let inAvvio = false;
  let corsa: Promise<void> = Promise.resolve();

  const aad = (chiave: string) => `segreti:${chiave}`;

  async function contaPerKid(): Promise<Map<number, number>> {
    const r = await pool.query<{ kid: number; n: number }>('SELECT kid, count(*)::int AS n FROM segreti GROUP BY kid ORDER BY kid');
    return new Map(r.rows.map((x) => [x.kid, x.n]));
  }

  /**
   * kid -> fino a quando serve per i file su B2 (export_cursore, 011). `incerto` = l'export è stato configurato ma la tabella manca, non ricorda
   * nessun file o database e B2 non concordano: non si sa quali chiavi servano, quindi nessuna si dichiara libera (fail closed).
   * Mai configurato e senza la 011 non ce ne sono; ogni altro errore si propaga.
   */
  async function trattenutiExport(): Promise<{ kid: Map<number, Date>; incerto: boolean }> {
    type RigaExport = { chiavi: Record<string, unknown>; sospeso: string | null; sequenza: string; errore: string | null };
    let righe: RigaExport[] = [];
    try {
      righe = (await pool.query<RigaExport>(`SELECT chiavi, in_sospeso->>'kid' AS sospeso, sequenza, ultimo_errore AS errore FROM export_cursore`)).rows;
    } catch (e) {
      if (!['42P01', '42703'].includes((e as { code?: string }).code ?? '')) throw e;
    }
    const senzaFile = righe.every((r) => Number(r.sequenza) === 0 && r.sospeso === null && Object.keys(r.chiavi).length === 0);
    const configurato = async () => (await pool.query('SELECT 1 FROM impostazioni WHERE chiave = $1', [CHIAVE_CONFIGURATO_DAL])).rowCount !== 0;
    const incerto = righe.some((r) => ERRORI_CATENA.includes(r.errore ?? '')) || (senzaFile && (await configurato()));
    const adesso = (o.ora ?? (() => new Date()))();
    const out = new Map<number, Date>();
    const segna = (kid: number, ultimo: Date) => {
      const fino = scadenzaChiaveExport(ultimo);
      if (fino > adesso && fino > (out.get(kid) ?? adesso)) out.set(kid, fino);
    };
    for (const r of righe) {
      for (const [kid, quando] of Object.entries(r.chiavi)) {
        // Data illeggibile: la chiave si tiene (contata da adesso).
        const d = new Date(String(quando));
        segna(Number(kid), Number.isNaN(d.getTime()) ? adesso : d);
      }
      // Un file caricato e non ancora confermato usa già quella chiave.
      if (r.sospeso !== null) segna(Number(r.sospeso), adesso);
    }
    return { kid: out, incerto };
  }

  async function leggiKidPortale(): Promise<number | undefined> {
    const r = await pool.query<{ valore: unknown }>('SELECT valore FROM impostazioni WHERE chiave = $1', [CHIAVE_KID_ATTIVO]);
    const v = r.rows[0]?.valore;
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
  }

  function ricarica(): number[] {
    if (!o.fileChiavi) return [];
    try {
      const c = leggiFileChiavi(o.fileChiavi, { obbligatorio: true });
      const nuove = cif.aggiungiChiavi(analizzaCifratura(c!.lista, c!.attiva).chiavi);
      if (nuove.length > 0) log.info({ evento: 'chiavi_aggiunte', kid: nuove }, 'chiavi principali nuove lette dal file');
      return nuove;
    } catch (e) {
      // I messaggi non contengono mai valori delle chiavi (src/chiave-file.ts, src/config.ts).
      log.warn({ evento: 'chiavi_file_non_riletto', err: (e as Error).message }, 'file delle chiavi non riletto: restano quelle già in uso');
      return [];
    }
  }

  /** Avviso critico per ogni kid del DB senza chiave: nessuna ri-cifratura di quei valori finché la chiave non torna nel file. */
  function avvisaSenzaChiave(kids: number[]): void {
    for (const kid of kids) {
      log.error({ evento: 'chiave_kid_mancante', kid }, 'valori cifrati con una chiave che non è nel file');
      o.notif.anomalia('chiave_kid_mancante', { kid });
    }
  }

  async function stato(): Promise<StatoRotazione> {
    const per = await contaPerKid();
    const { kid: archivio, incerto } = await trattenutiExport();
    const disponibili = cif.kidDisponibili();
    const attiva = cif.attiva;
    const senza = cif.verificaKid(per.keys());
    const tutti = [...new Set([...disponibili, ...per.keys()])].sort((a, b) => a - b);
    let daRicifrare = 0;
    for (const [kid, n] of per) if (kid !== attiva && !senza.includes(kid)) daRicifrare += n;
    return {
      kid_disponibili: disponibili,
      kid_attivo: attiva,
      kid_attivo_file: o.kidFile,
      scelto_dal_portale: kidPortale !== undefined && kidPortale === attiva,
      valori_per_kid: tutti.map((kid) => ({ kid, valori: per.get(kid) ?? 0, chiave_presente: disponibili.includes(kid), ...(archivio.has(kid) ? { serve_export_fino_al: archivio.get(kid)!.toISOString() } : {}) })),
      da_ri_cifrare: daRicifrare,
      kid_senza_chiave: senza,
      kid_non_piu_usati: incerto ? [] : disponibili.filter((k) => k !== attiva && (per.get(k) ?? 0) === 0 && !archivio.has(k)),
      kid_export_incerto: incerto,
      kid_trattenuti_export: [...archivio].filter(([k]) => k !== attiva).sort(([a], [b]) => a - b).map(([kid, fino]) => ({ kid, fino_al: fino.toISOString() })),
      ricifratura: { ...esito },
    };
  }

  async function auditServizio(azione: string, dettagli: Record<string, unknown>): Promise<void> {
    try {
      await scriviAudit(pool, { chi: 'servizio:cifratura', azione, oggetto: 'chiave principale', dettagli });
    } catch (e) {
      log.error({ err: (e as Error).message }, 'audit della ri-cifratura non scritto');
    }
  }

  /** Ri-cifratura a lotti: ogni valore in un UPDATE solo, valido solo se nel frattempo nessuno l'ha riscritto. */
  async function esegui(kid: number): Promise<void> {
    const senzaChiave = new Set<number>();
    try {
      let ultima = '';
      for (;;) {
        if (fermata) {
          log.warn({ evento: 'ricifratura_fermata' }, 'ri-cifratura fermata dall’arresto: riprende al prossimo avvio');
          esito = { ...esito, stato: 'ferma', finita_il: new Date().toISOString() };
          return;
        }
        const r = await pool.query<{ chiave: string; valore_cifrato: string; kid: number }>(
          'SELECT chiave, valore_cifrato, kid FROM segreti WHERE kid <> $1 AND chiave > $2 ORDER BY chiave LIMIT $3',
          [kid, ultima, lotto],
        );
        if (r.rows.length === 0) break;
        for (const riga of r.rows) {
          ultima = riga.chiave;
          if (!cif.kidDisponibili().includes(riga.kid)) {
            senzaChiave.add(riga.kid);
            esito.saltati++;
            continue;
          }
          let nuovo: string;
          try {
            nuovo = cif.cifra(cif.decifra(riga.valore_cifrato, aad(riga.chiave)), aad(riga.chiave));
          } catch {
            // Messaggio fisso di ErroreCifratura: nessun dettaglio. Il valore resta com'è.
            esito.errori++;
            continue;
          }
          const u = await pool.query('UPDATE segreti SET valore_cifrato = $3, kid = $4 WHERE chiave = $1 AND valore_cifrato = $2', [riga.chiave, riga.valore_cifrato, nuovo, cif.kidDi(nuovo)]);
          if (u.rowCount === 1) esito.fatti++;
          else esito.saltati++; // riscritto da qualcun altro nel frattempo (con il kid attivo): va bene così
        }
      }
      esito = { ...esito, stato: esito.errori > 0 || senzaChiave.size > 0 ? 'errore' : 'finita', finita_il: new Date().toISOString() };
      await auditServizio('cifratura.ricifratura_finita', { kid_nuovo: kid, convertiti: esito.fatti, saltati: esito.saltati, errori: esito.errori });
      avvisaSenzaChiave([...senzaChiave].sort((a, b) => a - b));
      if (esito.errori > 0) o.notif.anomalia('rotazione_chiave_errore', { kid, errori: esito.errori, saltati: esito.saltati, causa: 'valori non decifrabili con le chiavi del file (AAD o chiave diverse)' });
      else if (senzaChiave.size === 0) {
        const st = await stato();
        const liberi = st.kid_non_piu_usati;
        const tieni = st.kid_trattenuti_export.map((x) => x.kid);
        const dettaglio = [
          st.kid_export_incerto ? 'non togliere nessuna chiave: lo stato dell’archivio su B2 va prima riallineato' : liberi.length > 0 ? `ora puoi togliere dal file le chiavi con kid ${liberi.join(', ')}` : 'nessuna chiave da togliere',
          ...(tieni.length > 0 ? [`tieni le chiavi ${tieni.join(', ')}: servono per i file su B2`] : []),
        ].join('; ');
        o.notif.anomalia('rotazione_chiave_finita', { kid, numero: esito.fatti, dettaglio });
      }
      log.info({ evento: 'ricifratura_finita', kid, fatti: esito.fatti, saltati: esito.saltati, errori: esito.errori }, 'ri-cifratura completata');
    } catch (e) {
      esito = { ...esito, stato: 'errore', finita_il: new Date().toISOString() };
      log.error({ evento: 'ricifratura_fallita', err: (e as Error).message, fatti: esito.fatti }, 'ri-cifratura interrotta da un errore: si riprende dal portale o al prossimo avvio');
      o.notif.anomalia('rotazione_chiave_errore', { kid, errori: esito.errori, saltati: esito.saltati, causa: 'errore del database durante la ri-cifratura' });
      await auditServizio('cifratura.ricifratura_interrotta', { kid_nuovo: kid, convertiti: esito.fatti });
    }
  }

  async function avviaRicifratura(): Promise<void> {
    const kid = cif.attiva;
    const st = await stato();
    esito = { stato: 'in_corso', kid, fatti: 0, da_fare: st.da_ri_cifrare, saltati: 0, errori: 0, iniziata_il: new Date().toISOString(), finita_il: null };
    corsa = (async () => {
      await auditServizio('cifratura.ricifratura_avviata', { kid_nuovo: kid, da_fare: st.da_ri_cifrare });
      await esegui(kid);
    })();
    o.lavori?.traccia(corsa);
  }

  return {
    ricarica,
    ferma: () => void (fermata = true),
    attendi: () => corsa,
    stato,

    async avvia() {
      try {
        ricarica();
        const scelto = await leggiKidPortale();
        if (scelto !== undefined) {
          if (cif.kidDisponibili().includes(scelto)) {
            cif.impostaAttiva(scelto);
            kidPortale = scelto;
            o.invalida?.();
          } else {
            log.error({ evento: 'kid_portale_senza_chiave', kid: scelto }, 'il kid attivo scelto dal portale non è nel file: vale quello del file');
            o.notif.anomalia('chiave_kid_mancante', { kid: scelto });
          }
        }
        const st = await stato();
        avvisaSenzaChiave(st.kid_senza_chiave);
        // Riprende solo se la rotazione l'ha chiesta il portale: un file cambiato a mano non fa partire scritture da solo.
        if (kidPortale !== undefined && st.da_ri_cifrare > 0) await avviaRicifratura();
      } catch (e) {
        // 006 mancante (tabella assente) o DB giù: il servizio parte lo stesso con la chiave del file.
        log.warn({ evento: 'rotazione_non_avviata', codice: (e as { code?: string }).code, err: (e as Error).message }, 'rotazione della chiave principale: stato non letto dal DB');
      }
    },

    async attiva(kid, attore) {
      ricarica();
      if (!Number.isInteger(kid) || !cif.kidDisponibili().includes(kid)) throw new ErroreRotazione(400, 'kid sconosciuto: la sua chiave non è nel file');
      if (esito.stato === 'in_corso' || inAvvio) throw new ErroreRotazione(409, 'una ri-cifratura è già in corso');
      inAvvio = true;
      try {
        return await attivaKid(kid, attore);
      } finally {
        inAvvio = false;
      }
    },
  };

  async function attivaKid(kid: number, attore: Attore): Promise<StatoRotazione> {
    const prima = await stato();
    if (kid === cif.attiva && prima.da_ri_cifrare === 0) throw new ErroreRotazione(409, 'il kid è già attivo e non c’è niente da ri-cifrare');
    const precedente = cif.attiva;
    // Valori da convertire verso il kid nuovo (quelli con un'altra chiave nota nel file).
    const daConvertire = prima.valori_per_kid.filter((x) => x.kid !== kid && x.chiave_presente).reduce((n, x) => n + x.valori, 0);
    await inTransazione(pool, async (c) => {
      await c.query(
        `INSERT INTO impostazioni (chiave, valore, aggiornato_da) VALUES ($1, $2::jsonb, $3)
         ON CONFLICT (chiave) DO UPDATE SET valore = EXCLUDED.valore, aggiornato_il = now(), aggiornato_da = EXCLUDED.aggiornato_da`,
        [CHIAVE_KID_ATTIVO, JSON.stringify(kid), `${PREFISSO_SCRITTURA}${attore.chi}`],
      );
      await scriviAudit(c, { chi: attore.chi, ruolo: attore.ruolo, azione: 'cifratura.kid_attivato', oggetto: 'chiave principale', rete: attore.rete, dettagli: { kid_precedente: precedente, kid_nuovo: kid, da_convertire: daConvertire } });
    });
    cif.impostaAttiva(kid);
    kidPortale = kid;
    o.invalida?.();
    log.info({ evento: 'kid_attivato', kid_precedente: precedente, kid_nuovo: kid }, 'kid della chiave principale attivato dal portale');
    await avviaRicifratura();
    return stato();
  }
}

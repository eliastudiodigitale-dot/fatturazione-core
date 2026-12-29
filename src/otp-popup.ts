// Popup OTP nativo del portale (#213): regole senza Fastify. Quando il solo codice non basta più (accesso completo), quanti tentativi
// restano e come si riscrive la sessione. Tutto in memoria (una replica, `Recreate`): niente DB e mai il codice.
import { randomBytes } from 'node:crypto';
import type { DashboardConfig } from './config.js';
import type { Sessione } from './dashboard-auth.js';
import { MAX_CHIAVI_LIMITE, creaBloccoRifiuti, potaTesta } from './ratelimit.js';

/** Con il solo OTP si rinnova al massimo per questo tempo dall'ultimo codice (o accesso). */
export const MAX_ETA_OTP_S = 60 * 60;
/** Errori consecutivi per famiglia di sessioni (`origine`): al terzo il popup si chiude fino a un nuovo accesso. */
export const MAX_ERRORI_CONSECUTIVI = 3;
/** Errori per persona in un'ora, anche non consecutivi. */
export const MAX_ERRORI_ORA = 10;
/** Due errori ravvicinati valgono per Keycloak un minuto di attesa: tra un errore e il tentativo dopo passano almeno questi ms. */
export const PAUSA_DOPO_ERRORE_MS = 2000;

export type MotivoAccesso = 'non_configurato' | 'sessione_vecchia' | 'mfa_mancante' | 'otp_vecchio' | 'troppi_errori' | 'uscita';

export interface StatoTentativi {
  troppiErrori(origine: string, sub: string): boolean;
  uscita(origine: string): boolean;
}

/** Primo motivo per cui serve l'accesso completo, o undefined se il popup può rinnovare. Usata dalla rotta e da /me. */
export function motivoAccessoCompleto(
  s: Sessione,
  cfg: Pick<DashboardConfig, 'otp' | 'acrRichiesto' | 'amrAmmessi'>,
  stato: StatoTentativi,
  oraMs: number,
): MotivoAccesso | undefined {
  if (!cfg.otp) return 'non_configurato';
  if (typeof s.utente !== 'string' || !s.utente || typeof s.origine !== 'string' || !s.origine) return 'sessione_vecchia';
  const t = s.auth_time;
  if (s.acr !== cfg.acrRichiesto || !Array.isArray(s.amr) || !s.amr.some((m) => cfg.amrAmmessi.includes(String(m).toLowerCase())) || typeof t !== 'number' || !Number.isFinite(t))
    return 'mfa_mancante';
  if (Math.floor(oraMs / 1000) - t > MAX_ETA_OTP_S) return 'otp_vecchio';
  if (stato.troppiErrori(s.origine, s.sub)) return 'troppi_errori';
  if (stato.uscita(s.origine)) return 'uscita';
  return undefined;
}

export function creaTentativiOtp(o: { ora?: () => number; maxChiavi?: number } = {}) {
  const ora = o.ora ?? Date.now;
  const maxChiavi = o.maxChiavi ?? MAX_CHIAVI_LIMITE;
  /** origine -> errori consecutivi, fino alla scadenza della famiglia. */
  const famiglie = new Map<string, { n: number; fino: number }>();
  /** origini da cui si è usciti, fino alla loro scadenza. */
  const uscite = new Map<string, number>();
  /** sub -> ultimo errore (ms). */
  const ultimi = new Map<string, number>();
  const inCorso = new Set<string>();
  const perSub = creaBloccoRifiuti({ max: MAX_ERRORI_ORA, finestraMs: 3600_000, bloccoMs: 3600_000, ora, maxChiavi });

  return {
    troppiErrori(origine: string, sub: string): boolean {
      const f = famiglie.get(origine);
      return (f !== undefined && f.fino > ora() && f.n >= MAX_ERRORI_CONSECUTIVI) || perSub.bloccato(sub);
    },
    uscita(origine: string): boolean {
      return (uscite.get(origine) ?? 0) > ora();
    },
    /** `exp` in secondi Unix: oltre, la famiglia è comunque scaduta. */
    esci(origine: string, exp: number): void {
      uscite.delete(origine);
      potaTesta(uscite, (fino) => fino <= ora(), maxChiavi);
      uscite.set(origine, exp * 1000);
    },
    /** Un solo tentativo alla volta per persona. Sincrona: va chiamata prima di ogni await. Se va a buon fine, poi `libera`. */
    prenota(sub: string): { ok: true } | { ok: false; attesa_s: number } {
      if (inCorso.has(sub)) return { ok: false, attesa_s: Math.ceil(PAUSA_DOPO_ERRORE_MS / 1000) };
      const resta = (ultimi.get(sub) ?? -Infinity) + PAUSA_DOPO_ERRORE_MS - ora();
      if (resta > 0) return { ok: false, attesa_s: Math.ceil(resta / 1000) };
      inCorso.add(sub);
      return { ok: true };
    },
    libera(sub: string): void {
      inCorso.delete(sub);
    },
    /** Registra un codice rifiutato. `chiuso`: da ora serve l'accesso completo. */
    errore(origine: string, sub: string, exp: number): { rimasti: number; chiuso: boolean } {
      const t = ora();
      const prima = famiglie.get(origine);
      const n = (prima && prima.fino > t ? prima.n : 0) + 1;
      famiglie.delete(origine);
      potaTesta(famiglie, (v) => v.fino <= t, maxChiavi);
      famiglie.set(origine, { n, fino: exp * 1000 });
      ultimi.delete(sub);
      potaTesta(ultimi, (v) => t - v >= PAUSA_DOPO_ERRORE_MS, maxChiavi);
      ultimi.set(sub, t);
      perSub.rifiuto(sub);
      const rimasti = Math.max(0, MAX_ERRORI_CONSECUTIVI - n);
      return { rimasti, chiuso: rimasti === 0 || perSub.bloccato(sub) };
    },
    /** Codice giusto: gli errori consecutivi ripartono da zero (il conteggio orario per persona resta). */
    successo(origine: string): void {
      famiglie.delete(origine);
    },
  };
}

/** La sessione dopo un codice accettato: cambiano solo il momento dell'OTP e l'identificativo; persona, ruoli e scadenza restano. */
export function rinnovaSessione(s: Sessione, oraMs: number): Sessione {
  return { ...s, auth_time: Math.floor(oraMs / 1000), sid: randomBytes(16).toString('base64url') };
}

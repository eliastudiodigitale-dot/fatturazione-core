// Postgres di PROVA in Docker sul Mac (mai il VPS). Ricrea da zero DB e ruoli a ogni esecuzione,
// applica le migrazioni del repo nello stesso modo previsto in produzione (001 owner, 002 superutente, 003-008 e 010-013 owner).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CONTAINER, PORTA } from './env.js';

export function sh(args: string[], input?: string) {
  return execFileSync('docker', args, { input, stdio: ['pipe', 'pipe', 'pipe'] }).toString();
}
function psqlIn(container: string, utente: string, db: string, sql: string, vars: string[] = [], unaTransazione = false) {
  return sh(['exec', '-i', container, 'psql', '-q', '-U', utente, '-d', db, '-v', 'ON_ERROR_STOP=1', ...(unaTransazione ? ['-1'] : []), ...vars.flatMap((v) => ['-v', v])], sql);
}

export default function setup() {
  const esiste = sh(['ps', '-a', '--filter', `name=^${CONTAINER}$`, '--format', '{{.Status}}']).trim();
  if (!esiste) sh(['run', '-d', '--name', CONTAINER, '-e', 'POSTGRES_PASSWORD=test', '-p', `127.0.0.1:${PORTA}:5432`, 'postgres:16']);
  else if (!esiste.startsWith('Up')) sh(['start', CONTAINER]);
  prepara(CONTAINER);
}

/** Aspetta il Postgres del contenitore, poi ricrea da zero DB e ruoli e applica le migrazioni. */
export function prepara(container: string) {
  const psql = (utente: string, db: string, sql: string, vars: string[] = [], unaTransazione = false) => psqlIn(container, utente, db, sql, vars, unaTransazione);
  for (let i = 0; ; i++) {
    try {
      sh(['exec', container, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1']);
      psql('postgres', 'postgres', 'SELECT 1;');
      break;
    } catch {
      if (i > 60) throw new Error('Postgres di prova non pronto');
      execFileSync('sleep', ['0.5']);
    }
  }
  psql(
    'postgres',
    'postgres',
    `DROP DATABASE IF EXISTS fatturazione WITH (FORCE);
     DROP DATABASE IF EXISTS fatturazione_prova WITH (FORCE);
     DROP ROLE IF EXISTS fatturazione_app;
     DROP ROLE IF EXISTS fatturazione;
     CREATE ROLE fatturazione LOGIN PASSWORD 'owner_test';
     CREATE DATABASE fatturazione OWNER fatturazione;`,
  );
  const mig = (f: string) => readFileSync(new URL(`../../migrations/${f}`, import.meta.url), 'utf8');
  psql('fatturazione', 'fatturazione', mig('001_schema.sql'));
  psql('postgres', 'fatturazione', mig('002_permessi.sql'), ['pw=app_test']);
  psql('fatturazione', 'fatturazione', mig('003_lettura_contatori.sql'));
  // 004 corregge l'ordine numero/data; con SOLO_001_002=1 si verifica il comportamento attuale del VPS.
  if (process.env.SOLO_001_002 !== '1') psql('fatturazione', 'fatturazione', mig('004_data_riserva_ordinata.sql'));
  // 005: SLA, risposte rapide, utenti del portale (bozza, non applicata sul VPS). Nessuna tabella di CRM o ticket (#59, #74).
  psql('fatturazione', 'fatturazione', mig('005_sla_risposte_utenti.sql'));
  // 006: impostazioni, business (senza seed), segreti cifrati, audit, sessioni, pagamenti (bozza, non applicata sul VPS).
  psql('fatturazione', 'fatturazione', mig('006_impostazioni_business_pagata.sql'));
  // 007: totale nei documenti, riserva_numero con il totale, attività = id dello spazio ClickUp (bozza, non applicata sul VPS).
  psql('fatturazione', 'fatturazione', mig('007_documenti_totale_attivita.sql'), [], true); // come il Job: psql -1, una sola transazione
  // 008: centro avvisi (bozza, non applicata sul VPS), indipendente da 005-007.
  psql('fatturazione', 'fatturazione', mig('008_avvisi.sql'), [], true);
  // 010: nota di credito, tipo nuovo nei CHECK di contatori e documenti (bozza, non applicata sul VPS), indipendente da 005-009.
  psql('fatturazione', 'fatturazione', mig('010_nota_credito.sql'), [], true);
  // 011: export del registro, retention di audit_log a 30 giorni dopo l'export (bozza, non applicata sul VPS); richiede la 006.
  psql('fatturazione', 'fatturazione', mig('011_export_registro.sql'), [], true);
  // 012: UPDATE di documenti.business al ruolo del servizio (bozza, non applicata sul VPS).
  psql('fatturazione', 'fatturazione', mig('012_attivita_documenti.sql'), [], true);
  // 013: UPDATE di documenti.totale e documenti.data_riserva (bozza, non applicata sul VPS).
  psql('fatturazione', 'fatturazione', mig('013_totale_data_documenti.sql'), [], true);
}

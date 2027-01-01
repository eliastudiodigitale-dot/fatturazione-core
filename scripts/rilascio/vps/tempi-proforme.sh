#!/usr/bin/env bash
# Tempi di anteprima e Approva dai log del servizio, da root sul VPS (parte del pacchetto di scripts/rilascio/mac.sh). SOLA LETTURA.
#   bash tempi-proforme.sh [ore indietro, predefinito 24]
# Stampa solo orari, durate, conteggi e nomi delle fasi: mai id, indirizzi, nomi, importi o altro dei log. Legge gli eventi proforma_tempi,
# proforma_sottotask_singole e proforma_livelli; per una versione senza quegli eventi (0.2.7) i tempi delle richieste di anteprima e Approva.
# I log sono del pod in funzione: un rilascio li azzera.
set -euo pipefail
umask 077
ORE="${1:-24}"
ferma() { echo "ESITO: FERMO tempi-proforme: $*"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "STOP: serve una sessione già aperta come root. Non ho fatto nulla."; exit 1; }
[[ "$ORE" =~ ^[1-9][0-9]{0,3}$ ]] || ferma "uso: bash tempi-proforme.sh [ore]"
for x in k3s python3; do command -v "$x" > /dev/null 2>&1 || ferma "manca il programma $x"; done
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
k3s kubectl -n platform logs deployment/fatturazione-core --since="$((ORE * 60))m" > "$T/log" 2>/dev/null || ferma "non leggo i log del servizio"

python3 -I - "$T/log" <<'PY' || ferma "non riesco a leggere le righe dei log"
import json, re, sys, time

NOME = re.compile(r'^[a-z_]{1,30}$')
ROTTA = re.compile(r'^/dashboard/api/proforme/[A-Za-z0-9_-]{1,64}/(anteprima|approva|riprova-email)$')


def numero(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else 0


def nome(v):
    return v if isinstance(v, str) and NOME.match(v) else '?'


def quando(r):
    t = r.get('time')
    return time.strftime('%d/%m %H:%M:%S', time.localtime(t / 1000)) if isinstance(t, (int, float)) else '--'


def coppie(v):
    return ' '.join(f'{nome(k)}={numero(n)}' for k, n in v.items()) if isinstance(v, dict) else ''


def attese(r):
    # Le versioni fino alla 0.2.8 non le scrivono: la riga resta com'era.
    if 'finestra_ms' not in r:
        return ''
    testo = (
        f"\n      attese: finestra al minuto {numero(r.get('finestra_ms'))} ms, 429 {numero(r.get('attesa_429_ms'))} ms ({numero(r.get('n_429'))} risposte 429);"
        f" già in finestra all'inizio: {numero(r.get('in_finestra'))} (di fondo {numero(r.get('in_finestra_fondo'))})"
    )
    fasi = r.get('attese_fasi')
    if isinstance(fasi, dict):
        for k, v in fasi.items():
            if isinstance(v, dict):
                testo += f"\n        fase {nome(k)}: finestra {numero(v.get('finestra_ms'))} ms, 429 {numero(v.get('attesa_429_ms'))} ms ({numero(v.get('n_429'))})"
    return testo


rotte, righe = {}, []
for linea in open(sys.argv[1], encoding='utf-8', errors='replace'):
    try:
        r = json.loads(linea)
    except ValueError:
        continue
    if not isinstance(r, dict):
        continue
    evento, rid = r.get('evento'), r.get('reqId')
    if evento == 'proforma_tempi':
        righe.append(
            f"{quando(r)}  {nome(r.get('tipo'))} {nome(r.get('esito'))}  totale {numero(r.get('ms'))} ms, {numero(r.get('richieste'))} richieste ClickUp"
            f" (coda {numero(r.get('attesa_ms'))} ms, ClickUp {numero(r.get('clickup_ms'))} ms), PDF {numero(r.get('gotenberg_ms'))} ms,"
            f" email {numero(r.get('brevo_ms'))} ms, dalla memoria: {'sì' if r.get('memoria') is True else 'no'}\n      fasi ms: {coppie(r.get('fasi'))}{attese(r)}"
        )
    elif evento == 'proforma_sottotask_singole':
        righe.append(f"{quando(r)}  sottotask rilette una per una: {coppie(r.get('singole'))}")
    # Solo nei log delle versioni fino alla 0.2.8.
    elif evento == 'proforma_livelli':
        righe.append(f"{quando(r)}  prova dei livelli delle sottotask: {nome(r.get('esito'))}")
    elif r.get('msg') == 'incoming request' and isinstance(r.get('req'), dict):
        m = ROTTA.match(str(r['req'].get('url', '')))
        if m and rid is not None:
            rotte[rid] = m.group(1)
    elif r.get('msg') == 'request completed' and rid in rotte:
        stato = r.get('res', {}).get('statusCode') if isinstance(r.get('res'), dict) else None
        righe.append(f"{quando(r)}  richiesta {rotte.pop(rid)}: {numero(r.get('responseTime'))} ms (risposta {numero(stato)})")

print('\n'.join(righe) if righe else 'Nessuna anteprima o approvazione nei log di questo periodo.')
PY
echo "ESITO: OK tempi-proforme: letti i log delle ultime $ORE ore (orari del VPS). Non ho cambiato nulla."

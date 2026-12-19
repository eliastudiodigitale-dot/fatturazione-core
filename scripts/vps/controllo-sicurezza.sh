#!/usr/bin/env bash
# Controllo di sicurezza del VPS in SOLA LETTURA (#158, #157; checklist in docs/sicurezza/ricerca-2026-12-19.md).
# Non modifica nulla, non installa nulla, non riavvia nulla. Non stampa MAI valori di Secret, token, cookie
# o variabili d'ambiente: dei Secret e delle variabili compaiono solo i nomi, dei cookie solo nome e attributi.
# Tracce sul VPS: il file copiato in ~/ (il comando consigliato lo rimuove a fine lavoro); la cache di kubectl
# (~/.kube/cache e, con sudo k3s kubectl, /root/.kube/cache); i log di sudo e di ssh; la cache dei privilegi di `sudo -v`.
# ATTENZIONE: l'output contiene IP, nomi utente, nomi di pod e di Secret (mai i valori). Rileggilo prima di
# incollarlo fuori da questa chat.
#
# DOVE SI LANCIA: dal Mac, contro il VPS (alias SSH vps-se, utente elia con sudo; docs/VPS.md).
# Il repo non è sul VPS: lo script si copia o si passa da Mac.
#
# Opzione B (consigliata: sudo con password; lo script la chiede una volta all'inizio):
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && scp scripts/vps/controllo-sicurezza.sh vps-se:controllo-sicurezza.sh && ssh -t vps-se 'bash ~/controllo-sicurezza.sh; rm -f ~/controllo-sicurezza.sh'
#   (incolla in chat l'output del terminale, dalla riga "INIZIO" alla riga "FINE")
#
# Opzione A (solo se sudo non chiede la password; senza sudo le sezioni con sudo dicono "non disponibile"):
#   cd /Users/elia/offline/REPO-locali/fatturazione-core && ssh vps-se 'bash -s' < scripts/vps/controllo-sicurezza.sh 2>&1 | tee ~/controllo-sicurezza.txt
#
# Dal Mac, a parte (porte raggiungibili da internet, punto 5 della checklist; IP in docs/VPS.md):
#   nmap -Pn -p 22,80,443,2379,5432,6443,8080,10250 185.229.239.205
set -u

sez() { printf '\n===== %s =====\n' "$1"; }
sub() { printf -- '-- %s\n' "$1"; }
nd() { echo "non disponibile: $1"; }
# Esegue un comando senza sudo e dice "non disponibile" se manca o fallisce senza output.
r() {
  local out rc
  if ! command -v "$1" >/dev/null 2>&1; then nd "$1 non installato"; return 0; fi
  out=$("$@" 2>&1 </dev/null); rc=$?
  if [ -n "$out" ]; then printf '%s\n' "$out"; fi
  if [ "$rc" -ne 0 ]; then echo "(uscita $rc)"; fi
  return 0
}
# Come r, con sudo esplicito per il singolo comando (senza password: il permesso si chiede una volta all'inizio).
sd() {
  local out rc
  if [ "$SUDO_OK" != si ]; then nd "serve sudo ($*)"; return 0; fi
  out=$(sudo -n "$@" 2>&1 </dev/null); rc=$?
  if [ -n "$out" ]; then printf '%s\n' "$out"; fi
  if [ "$rc" -ne 0 ]; then echo "(uscita $rc)"; fi
  return 0
}
# Maschera le intestazioni sensibili (nome in qualunque maiuscolo/minuscolo): del cookie restano nome e attributi,
# della Location solo schema e host. Legge le intestazioni da stdin.
maschera_intestazioni() {
  awk '{
    l=$0; n=tolower(substr(l,1,11));
    if (n=="set-cookie:") {
      rest=substr(l,12); sub(/^[ \t]+/,"",rest);
      i=index(rest,"="); j=index(rest,";");
      if (i>0 && (j==0 || i<j)) { print "set-cookie: " substr(rest,1,i-1) "=<valore omesso>" (j>0 ? substr(rest,j) : "") }
      else { print "set-cookie: <formato non riconosciuto, omesso>" }
    } else if (tolower(substr(l,1,9))=="location:") {
      rest=substr(l,10); sub(/^[ \t]+/,"",rest);
      if (match(rest,/^https?:\/\/[^\/?#]*/)) { print "location: " substr(rest,1,RLENGTH) "/... (percorso e parametri omessi)" }
      else { print "location: <percorso relativo, omesso>" }
    }
  }'
}
# Filtra: stampa solo le righe che combaciano, o "nessuna riga" se non c'è nulla.
solo() { local o; o=$(grep -iE "$1" 2>/dev/null); if [ -n "$o" ]; then printf '%s\n' "$o"; else echo "(nessuna riga corrispondente)"; fi; }

echo "INIZIO controllo-sicurezza $(date -Is) su $(hostname)"
echo "utente: $(id -un)  architettura: $(uname -m)  tty: $([ -t 0 ] && echo si || echo no)"

SUDO_OK=no
if sudo -n true 2>/dev/null; then SUDO_OK=si
elif [ -t 0 ]; then
  echo "serve la password di sudo (una volta sola, per i comandi di sola lettura che richiedono root)"
  sudo -v 2>/dev/null && sudo -n true 2>/dev/null && SUDO_OK=si
fi
echo "sudo utilizzabile senza altre richieste: $SUDO_OK"

KMODE=nessuno
if command -v kubectl >/dev/null 2>&1 && kubectl get ns >/dev/null 2>&1; then KMODE=plain
elif [ "$SUDO_OK" = si ] && sudo -n k3s kubectl get ns >/dev/null 2>&1; then KMODE=sudo; fi
echo "kubectl: modo=$KMODE (plain = kubectl come elia; sudo = k3s kubectl con sudo, perché elia non legge il cluster)"
k() {
  case "$KMODE" in
    plain) kubectl "$@" 2>&1 </dev/null ;;
    sudo) sudo -n k3s kubectl "$@" 2>&1 </dev/null ;;
    *) nd "kubectl non utilizzabile" ;;
  esac
}

# Righe di tabella dei pod (namespace, nome, immagini) usate in più sezioni.
IMMAGINI=$(k get pods -A -o jsonpath='{range .items[*]}{.metadata.namespace}{"\t"}{.metadata.name}{"\t"}{range .spec.initContainers[*]}{.image}{" "}{end}{range .spec.containers[*]}{.image}{" "}{end}{"\n"}{end}')

# ---------------------------------------------------------------- 0
sez "0. sistema"
r grep -E '^(PRETTY_NAME|VERSION_ID)=' /etc/os-release
echo "uptime: $(uptime -p 2>/dev/null || nd uptime)"
if [ -f /var/run/reboot-required ]; then echo "RIAVVIO RICHIESTO (/var/run/reboot-required presente)"; sub "pacchetti che lo richiedono"; cat /var/run/reboot-required.pkgs 2>/dev/null || true; else echo "riavvio non richiesto"; fi

# ---------------------------------------------------------------- 1
sez "1. kernel e Ubuntu"
echo "kernel in esecuzione: $(uname -r)"
sub "pacchetti linux-image installati"
dpkg -l 'linux-image-*' 2>/dev/null | awk '/^ii/ {print $2, $3}' | solo '.'
sub "meta-pacchetto linux-image-generic"
r dpkg-query -W -f='${Package} ${Version}\n' linux-image-generic
sub "Ubuntu Pro / Livepatch"
if command -v pro >/dev/null 2>&1; then pro status 2>&1 | head -25; else nd "pro non installato"; fi
if command -v canonical-livepatch >/dev/null 2>&1; then sd canonical-livepatch status; else nd "canonical-livepatch non installato"; fi
sub "sysctl del kernel"
for p in kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_bpf_disabled kernel.kptr_restrict kernel.dmesg_restrict fs.suid_dumpable kernel.yama.ptrace_scope kernel.core_pattern kernel.unprivileged_userns_clone user.max_user_namespaces kernel.modules_disabled; do
  v=$(sysctl -n "$p" 2>/dev/null) && echo "$p = $v" || echo "$p = non disponibile"
done
sub "sysctl di rete"
for p in net.ipv4.conf.all.rp_filter net.ipv4.conf.default.rp_filter net.ipv4.conf.all.accept_redirects net.ipv4.conf.default.accept_redirects net.ipv4.conf.all.send_redirects net.ipv4.conf.default.send_redirects net.ipv4.conf.all.accept_source_route net.ipv4.conf.all.log_martians net.ipv4.tcp_syncookies net.ipv4.ip_forward net.ipv6.conf.all.accept_redirects net.ipv6.conf.all.accept_ra; do
  v=$(sysctl -n "$p" 2>/dev/null) && echo "$p = $v" || echo "$p = non disponibile"
done
sub "sysctl di file system e memoria"
for p in fs.protected_hardlinks fs.protected_symlinks fs.protected_fifos fs.protected_regular vm.swappiness; do
  v=$(sysctl -n "$p" 2>/dev/null) && echo "$p = $v" || echo "$p = non disponibile"
done
sub "swap attivo (#65: deve essere spento)"
swapon --show 2>&1 | solo '.' | head -5
n=$(grep -cE '^[^#].*[[:space:]]swap[[:space:]]' /etc/fstab 2>/dev/null)
echo "voci swap in /etc/fstab: ${n:-0}"
sub "moduli: blacklist e caricati (usb-storage, dccp, sctp)"
grep -rhE '^(blacklist|install)[[:space:]]+(usb[-_]storage|dccp|sctp)' /etc/modprobe.d/ 2>/dev/null | solo '.'
lsmod 2>/dev/null | grep -E '^(usb_storage|dccp|sctp)[[:space:]]' | solo '.'
sub "aggiornamenti di sicurezza in sospeso (la cache apt può essere vecchia: vale l'ultimo apt update)"
apt list --upgradable 2>/dev/null | grep -iE 'security' | solo '.' | head -40
echo "aggiornamenti totali in sospeso: $(apt list --upgradable 2>/dev/null | grep -vc '^Listing')"
echo "ultimo apt update: $(stat -c %y /var/lib/apt/periodic/update-success-stamp 2>/dev/null || nd 'stamp assente')"
sub "needrestart (servizi da riavviare dopo gli aggiornamenti, solo elenco)"
if command -v needrestart >/dev/null 2>&1; then
  if [ "$SUDO_OK" = si ]; then timeout 60 sudo -n needrestart -b -r l 2>&1 | head -30; else nd "serve sudo"; fi
else nd "needrestart non installato"; fi

# ---------------------------------------------------------------- 2
sez "2. unattended-upgrades"
echo "pacchetto: $(dpkg-query -W -f='${Version}' unattended-upgrades 2>/dev/null || echo 'non installato')"
echo "servizio: attivo=$(systemctl is-active unattended-upgrades 2>&1)  abilitato=$(systemctl is-enabled unattended-upgrades 2>&1)"
echo "timer apt-daily: $(systemctl is-active apt-daily.timer 2>&1)  apt-daily-upgrade: $(systemctl is-active apt-daily-upgrade.timer 2>&1)"
sub "/etc/apt/apt.conf.d/20auto-upgrades"
grep -vE '^\s*(//|$)' /etc/apt/apt.conf.d/20auto-upgrades 2>/dev/null | solo '.'
sub "50unattended-upgrades (righe attive)"
grep -vE '^\s*(//|#|$)' /etc/apt/apt.conf.d/50unattended-upgrades 2>/dev/null | solo '.'
sub "ultimi log di unattended-upgrades"
tail -5 /var/log/unattended-upgrades/unattended-upgrades.log 2>&1 | cut -c1-200

# ---------------------------------------------------------------- 3
sez "3. OpenSSH"
echo "client: $(ssh -V 2>&1)"
r dpkg-query -W -f='openssh-server ${Version}\n' openssh-server
echo "sshd: $(/usr/sbin/sshd -V 2>&1 | grep -m1 OpenSSH || nd sshd)"
sub "configurazione effettiva (sshd -T, solo le opzioni rilevanti)"
if [ "$SUDO_OK" = si ]; then
  sudo -n sshd -T 2>&1 | grep -iE '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|pubkeyacceptedalgorithms|maxauthtries|logingracetime|x11forwarding|allowagentforwarding|allowtcpforwarding|allowusers|allowgroups|denyusers|gssapiauthentication|usedns|clientaliveinterval|clientalivecountmax|permitemptypasswords|port|listenaddress|ciphers|macs|kexalgorithms|hostkeyalgorithms) ' | solo '.'
else nd "serve sudo (sshd -T)"; fi
sub "file in sshd_config.d"
ls -l /etc/ssh/sshd_config.d/ 2>&1 | head -20
sub "fail2ban / CrowdSec"
echo "fail2ban: $(systemctl is-active fail2ban 2>&1)  crowdsec: $(systemctl is-active crowdsec 2>&1)"
if command -v fail2ban-client >/dev/null 2>&1; then sd fail2ban-client status; sd fail2ban-client status sshd; else nd "fail2ban-client non installato"; fi
sub "tentativi falliti di login ssh negli ultimi 7 giorni (solo il numero)"
if [ "$SUDO_OK" = si ]; then echo "Failed: $(sudo -n journalctl -u ssh --since -7d --no-pager 2>/dev/null | grep -c 'Failed')"; else nd "serve sudo"; fi

# ---------------------------------------------------------------- 4
sez "4. sudo, polkit, PAM"
echo "sudo -V: $(sudo -V 2>/dev/null | head -1 || nd sudo)"
r dpkg-query -W -f='sudo ${Version}\n' sudo
sub "sudo -l (permessi di elia)"
if [ "$SUDO_OK" = si ]; then sudo -n -l 2>&1; else nd "serve sudo"; fi
sub "NOPASSWD in /etc/sudoers e sudoers.d"
if [ "$SUDO_OK" = si ]; then sudo -n grep -rn 'NOPASSWD' /etc/sudoers /etc/sudoers.d 2>/dev/null | solo '.'; else nd "serve sudo"; fi
sub "Defaults di sudo (use_pty, timestamp_timeout, logfile)"
if [ "$SUDO_OK" = si ]; then sudo -n grep -rhE '^\s*Defaults' /etc/sudoers /etc/sudoers.d 2>/dev/null | solo '.'; else nd "serve sudo"; fi
sub "polkit e pkexec"
dpkg -l policykit-1 polkitd pkexec 2>/dev/null | awk '/^ii/ {print $2, $3}' | solo '.'
sub "pam_faillock"
grep -rn 'faillock' /etc/pam.d/ 2>/dev/null | solo '.' | head -5
sub "file SUID (fuori dai file system esterni; max 90 s)"
timeout 90 find / -xdev -perm -4000 -type f 2>/dev/null | sort | solo '.'

# ---------------------------------------------------------------- 5
sez "5. porte e firewall"
sub "porte in ascolto (ss -tulpn, con i processi se c'è sudo)"
if [ "$SUDO_OK" = si ]; then sudo -n ss -tulpn 2>&1; else ss -tuln 2>&1; echo "(senza sudo non si vedono i processi)"; fi
sub "porte critiche da non esporre: 6443 10250 2379 8080 5432"
{ if [ "$SUDO_OK" = si ]; then sudo -n ss -tlnH 2>/dev/null; else ss -tlnH 2>/dev/null; fi; } | grep -E ':(6443|10250|2379|8080|5432)[[:space:]]' | solo '.'
sub "ufw"
if command -v ufw >/dev/null 2>&1; then sd ufw status verbose; else nd "ufw non installato"; fi
sub "nftables / iptables: numero di regole (solo conteggio)"
if [ "$SUDO_OK" = si ]; then echo "nft: $(sudo -n nft list ruleset 2>/dev/null | wc -l) righe; iptables: $(sudo -n iptables -S 2>/dev/null | wc -l) regole"; else nd "serve sudo"; fi

# ---------------------------------------------------------------- 6
sez "6. k3s, containerd, runc"
r k3s --version
sub "versione server/nodo"
k get nodes -o wide | cut -c1-260
sub "containerd (k3s ctr version)"
if command -v k3s >/dev/null 2>&1; then sd k3s ctr version; else nd "k3s non nel PATH"; fi
sub "runc incluso in k3s (release di k3s successiva a nov 2025 e runc >= 1.2.8 / 1.3.3)"
for f in /var/lib/rancher/k3s/data/current/bin/runc /var/lib/rancher/k3s/data/*/bin/runc; do
  [ -x "$f" ] && { if [ "$SUDO_OK" = si ]; then echo "$f: $(sudo -n "$f" --version 2>&1 | head -1)"; else echo "$f: $("$f" --version 2>&1 | head -1)"; fi; }
done
echo "runc di sistema: $(command -v runc >/dev/null 2>&1 && runc --version 2>&1 | head -1 || echo 'non presente')"
dpkg -l runc containerd containerd.io 2>/dev/null | awk '/^ii/ {print $2, $3}' | solo '.'
sub "cifratura dei Secret (k3s secrets-encrypt status)"
sd k3s secrets-encrypt status
sub "permessi dei file di kubeconfig e delle credenziali (solo permessi, mai il contenuto)"
stat -c '%a %U:%G %n' /etc/rancher/k3s/k3s.yaml "$HOME/.kube/config" 2>&1
if [ "$SUDO_OK" = si ]; then sudo -n stat -c '%a %U:%G %n' /var/lib/rancher/k3s/server/cred /var/lib/rancher/k3s/server/token /etc/rancher/k3s 2>&1; fi
sub "configurazione di k3s (solo i NOMI delle chiavi, mai i valori)"
if [ "$SUDO_OK" = si ]; then
  for f in /etc/rancher/k3s/config.yaml /etc/rancher/k3s/config.yaml.d/*.yaml; do
    [ -f "$f" ] && { echo "$f:"; sudo -n sed -nE 's/^([A-Za-z0-9_.-]+):.*/\1/p' "$f" 2>/dev/null | sort -u | tr '\n' ' '; echo; }
  done
  echo "protect-kernel-defaults impostato: $(sudo -n grep -rlE '^protect-kernel-defaults' /etc/rancher/k3s 2>/dev/null | wc -l) file; secrets-encryption impostato: $(sudo -n grep -rlE '^secrets-encryption' /etc/rancher/k3s 2>/dev/null | wc -l) file"
else nd "serve sudo"; fi

# ---------------------------------------------------------------- 7
sez "7. cluster: RBAC di elia"
echo "contesto: $(kubectl config current-context 2>&1 | head -1)"
echo "server: $(kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || nd kubeconfig)"
sub "elia (kubectl normale) può leggere i Secret in platform?"
r kubectl auth can-i get secrets -n platform
r kubectl auth can-i list secrets -A
r kubectl auth can-i create pods/exec -n platform
r kubectl auth can-i '*' '*' --all-namespaces
sub "permessi di elia nel namespace platform (kubectl auth can-i --list)"
kubectl auth can-i --list -n platform 2>&1 | head -40 | cut -c1-200
sub "permessi del service account default di platform"
k auth can-i --list --as=system:serviceaccount:platform:default -n platform | head -25 | cut -c1-200
sub "ClusterRoleBinding verso cluster-admin (solo soggetti)"
k get clusterrolebinding -o jsonpath='{range .items[?(@.roleRef.name=="cluster-admin")]}{.metadata.name}{" -> "}{range .subjects[*]}{.kind}{":"}{.namespace}{"/"}{.name}{" "}{end}{"\n"}{end}'

# ---------------------------------------------------------------- 8
sez "8. cluster: namespace, Pod Security, NetworkPolicy"
sub "namespace e label pod-security.kubernetes.io"
k get ns -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.metadata.labels}{"\n"}{end}' | sed -E 's/"kubernetes.io\/metadata.name":"[^"]*",?//' | cut -c1-260
sub "NetworkPolicy per namespace"
k get networkpolicy -A -o wide | cut -c1-260
echo "namespace con pod ma SENZA NetworkPolicy:"
for ns in $(k get pods -A -o jsonpath='{range .items[*]}{.metadata.namespace}{"\n"}{end}' | sort -u); do
  n=$(k -n "$ns" get networkpolicy -o name 2>/dev/null | grep -c .)
  [ "$n" = 0 ] && echo "  $ns"
done
sub "pod: utente, privilegi, file system in sola lettura (per container)"
k get pods -A -o jsonpath='{range .items[*]}{.metadata.namespace}{"/"}{.metadata.name}{"\thostNetwork="}{.spec.hostNetwork}{"\tpodRunAsUser="}{.spec.securityContext.runAsUser}{"\tpodRunAsNonRoot="}{.spec.securityContext.runAsNonRoot}{"\tautomountSA="}{.spec.automountServiceAccountToken}{"\n"}{range .spec.containers[*]}{"    "}{.name}{" uid="}{.securityContext.runAsUser}{" nonroot="}{.securityContext.runAsNonRoot}{" priv="}{.securityContext.privileged}{" roRootFs="}{.securityContext.readOnlyRootFilesystem}{" privEsc="}{.securityContext.allowPrivilegeEscalation}{" capAdd="}{.securityContext.capabilities.add}{"\n"}{end}{end}' | cut -c1-260
sub "service e porte esposte fuori dal cluster (NodePort / LoadBalancer)"
k get svc -A --no-headers -o custom-columns='NS:.metadata.namespace,NOME:.metadata.name,TIPO:.spec.type,PORTE:.spec.ports[*].port' | grep -E 'NodePort|LoadBalancer' | solo '.'
sub "Traefik: argomenti rilevanti (dashboard, api, trustedIPs, forwardedHeaders)"
k -n kube-system get deploy traefik -o jsonpath='{range .spec.template.spec.containers[0].args[*]}{@}{"\n"}{end}' | grep -iE 'api|dashboard|insecure|trusted|forwarded|log' | solo '.'
sub "Traefik: middleware (HSTS e simili) e IngressRoute"
k get middleware -A 2>&1 | head -15
k get ingressroute -A 2>&1 | head -10

# ---------------------------------------------------------------- 9
sez "9. immagini e versioni (Keycloak, Postgres, app)"
sub "immagini di tutti i pod"
printf '%s\n' "$IMMAGINI" | cut -c1-260
sub "Keycloak (immagine; ultima 26.8.x da verificare, #158)"
printf '%s\n' "$IMMAGINI" | solo 'keycloak'
KCPOD=$(k get pods -A --no-headers -o custom-columns='NS:.metadata.namespace,NOME:.metadata.name' | grep -iE 'keycloak' | grep -viE 'postgres|db' | head -1)
echo "pod Keycloak: ${KCPOD:-NON TROVATO}"
if [ -n "${KCPOD:-}" ]; then
  KCNS=${KCPOD%% *}; KCN=${KCPOD##* }
  KCV=$(k -n "$KCNS" exec "$KCN" -- /opt/keycloak/bin/kc.sh --version | grep -iE 'keycloak|version' | head -2 | tr '\n' ' ')
  echo "versione (kc.sh --version): ${KCV:-non disponibile}"
  sub "Keycloak: NOMI delle variabili d'ambiente (mai i valori)"
  k -n "$KCNS" get pod "$KCN" -o jsonpath='{range .spec.containers[0].env[*]}{.name}{"\n"}{end}' | grep -E '^(KC_|KEYCLOAK_)' | sort | tr '\n' ' '; echo
  echo "KC_HOSTNAME fisso: $(k -n "$KCNS" get pod "$KCN" -o jsonpath='{range .spec.containers[0].env[*]}{.name}{"\n"}{end}' | grep -cE '^KC_HOSTNAME(_URL)?$')   KC_PROXY_HEADERS: $(k -n "$KCNS" get pod "$KCN" -o jsonpath='{range .spec.containers[0].env[*]}{.name}{"\n"}{end}' | grep -cE '^KC_PROXY')"
fi
sub "Postgres: immagine"
printf '%s\n' "$IMMAGINI" | solo 'postgres'
PGPOD=$(k -n platform get pods -o name 2>/dev/null | grep -m1 services-postgres)
echo "pod Postgres: ${PGPOD:-NON TROVATO}"
if [ -n "${PGPOD:-}" ]; then
  sub "Postgres: versione e impostazioni (psql locale del pod, nessuna password, nessun dato)"
  k -n platform exec "$PGPOD" -- psql -U services -d postgres -Atc "select version()" | cut -c1-200
  k -n platform exec "$PGPOD" -- psql -U services -d postgres -Atc "select 'password_encryption=' || current_setting('password_encryption') || ' ssl=' || current_setting('ssl') || ' listen_addresses=' || current_setting('listen_addresses') || ' log_connections=' || current_setting('log_connections')"
  sub "Postgres: ruoli (nome, superuser, bypassrls, login; nessun hash)"
  k -n platform exec "$PGPOD" -- psql -U services -d postgres -Atc "select rolname || ' super=' || rolsuper || ' bypassrls=' || rolbypassrls || ' login=' || rolcanlogin from pg_roles where rolname !~ '^pg_' order by 1"
fi
sub "app fatturazione-core: immagine, Node, utente effettivo"
printf '%s\n' "$IMMAGINI" | solo 'fatturazione-core'
echo "node: $(k -n platform exec deploy/fatturazione-core -- node -v 2>&1 | head -1)"
echo "uid del processo: $(k -n platform exec deploy/fatturazione-core -- id -u 2>&1 | head -1)"

# ---------------------------------------------------------------- 10
sez "10. Secret (solo NOMI), CronJob e backup offsite"
sub "Secret nel namespace platform e nomi delle chiavi (mai i valori)"
k -n platform get secrets -o go-template='{{range .items}}{{.metadata.name}}: {{range $k,$v := .data}}{{$k}} {{end}}{{"\n"}}{{end}}' | cut -c1-400
sub "CronJob"
k -n platform get cronjob -o wide | cut -c1-260
sub "il token Telegram compare nella riga di comando dei CronJob? (#157.6; solo sì/no, mai il testo)"
for cj in $(k -n platform get cronjob -o name 2>/dev/null | grep -E '^cronjob'); do
  n=$(k -n platform get "$cj" -o jsonpath='{range .spec.jobTemplate.spec.template.spec.containers[*]}{.command}{.args}{"\n"}{end}' 2>/dev/null | grep -ciE 'api\.telegram\.org/bot|TELEGRAM_BOT_TOKEN')
  echo "$cj: riferimenti al token nella riga di comando = $n (>0: da portare fuori, misura 6)"
done
sub "ultimi Job del backup offsite"
k -n platform get jobs --sort-by=.metadata.creationTimestamp 2>/dev/null | grep -iE 'NAME|offsite' | tail -4 | cut -c1-200

# ---------------------------------------------------------------- 11
sez "11. intestazioni del portale (solo quelle di sicurezza; mai valori dei cookie)"
HOST=https://gestione.gazzolaelia.it
if ! command -v curl >/dev/null 2>&1; then nd "curl non installato"; else
  for path in /dashboard /dashboard/login /dashboard/api/; do
    sub "GET $HOST$path"
    H=$(curl -s -o /dev/null -D - --max-time 20 "$HOST$path" 2>&1 | tr -d '\r')
    if [ -z "$H" ]; then nd "nessuna risposta"; continue; fi
    printf '%s\n' "$H" | head -1
    printf '%s\n' "$H" | grep -iE '^(strict-transport-security|content-security-policy|cache-control|x-content-type-options|referrer-policy|permissions-policy|cross-origin-opener-policy|cross-origin-resource-policy|x-frame-options|clear-site-data|pragma):' | cut -c1-400
    printf '%s\n' "$H" | grep -iE '^location:' | maschera_intestazioni
    # Cookie: solo nome e attributi, il valore (tutto fino al primo ';') è sostituito.
    C=$(printf '%s\n' "$H" | grep -iE '^set-cookie:' | maschera_intestazioni)
    if [ -n "$C" ]; then printf '%s\n' "$C"; else echo "set-cookie: nessuno"; fi
    printf '%s\n' "$H" | grep -ciE '^(strict-transport-security|content-security-policy|cache-control):' | sed 's/^/intestazioni principali presenti (su 3): /'
  done
  echo "(Clear-Site-Data si vede solo al logout con una sessione valida: da verificare nel codice, non da qui.)"

  sub "Keycloak: console admin e master dall'esterno (deve dare 403 o 404; solo codice HTTP)"
  KCHOSTS=$(k get ingress -A -o jsonpath='{range .items[*]}{range .spec.rules[*]}{.host}{"\n"}{end}{end}' | sort -u | grep -iE 'auth|sso|login|keycloak|id\.')
  echo "host Keycloak dagli Ingress: ${KCHOSTS:-nessuno riconosciuto dal nome (host degli Ingress sotto)}"
  [ -z "$KCHOSTS" ] && k get ingress -A -o custom-columns='NS:.metadata.namespace,NOME:.metadata.name,HOST:.spec.rules[*].host'
  for h in $KCHOSTS; do
    for p in /admin/master/console/ /realms/master/.well-known/openid-configuration /metrics /health; do
      echo "https://$h$p -> $(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "https://$h$p" 2>&1)"
    done
  done
  sub "Keycloak: well-known del realm del portale (issuer, PKCE, grant)"
  ISS=$(k -n platform get cm -o go-template='{{range .items}}{{with .data}}{{with index . "KEYCLOAK_ISSUER"}}{{.}}{{"\n"}}{{end}}{{end}}{{end}}' | grep -m1 '^http')
  if [ -n "${ISS:-}" ]; then
    echo "issuer: $ISS"
    WK=$(curl -s --max-time 15 "$ISS/.well-known/openid-configuration" 2>&1)
    if command -v jq >/dev/null 2>&1; then printf '%s\n' "$WK" | jq -c '{issuer, code_challenge_methods_supported, grant_types_supported, token_endpoint_auth_methods_supported, registration_endpoint, pushed_authorization_request_endpoint}' 2>&1 | cut -c1-500
    else printf '%s\n' "$WK" | grep -oE '"(issuer|code_challenge_methods_supported|registration_endpoint|pushed_authorization_request_endpoint)":("[^"]*"|\[[^]]*\])' | cut -c1-200; fi
  else echo "KEYCLOAK_ISSUER non trovato nelle ConfigMap di platform (potrebbe essere vuoto: portale non ancora configurato)"; fi
  echo "(brute force, MFA, durata dei token, eventi attivi e redirect URI si controllano solo dalla console admin di Keycloak: non verificabile da qui)"
fi

# ---------------------------------------------------------------- 12
sez "12. monitoraggio e audit"
echo "servizi: auditd=$(systemctl is-active auditd 2>&1) fail2ban=$(systemctl is-active fail2ban 2>&1) crowdsec=$(systemctl is-active crowdsec 2>&1)"
sub "auditd: regole"
if command -v auditctl >/dev/null 2>&1; then sd auditctl -l; else nd "auditctl non installato"; fi
sub "strumenti di integrità e verifica"
for c in aide debsums lynis rkhunter osv-scanner; do echo "$c: $(command -v "$c" || echo 'non installato')"; done
sub "ultimi accessi (last)"
last -a 2>/dev/null | head -6 | cut -c1-160
echo "ssh avviso Telegram al login (pam_exec): $(grep -rlE 'pam_exec' /etc/pam.d/sshd 2>/dev/null | wc -l) riferimento"

echo
echo "FINE controllo-sicurezza $(date -Is)"

# shellcheck shell=bash
# Sourced by the checks: which box they run on, from ERF_TARGET. See README.md.
target=${ERF_TARGET:?set it to lab:<name>, see checks/README.md}
target_name=${target#*:}
repo=${repo:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}

# moments <moment...>: when a check cuts the power. With ERF_SHORT, as before a release, only those in `short`.
moments() { if [ -n "${ERF_SHORT:-}" ]; then moments=("${short[@]}"); else moments=("$@"); fi; }

# Apple's ssh: macOS keeps other programs off the local network when a background process started them.
ssh_keyed=(/usr/bin/ssh -F none -i "${ERF_KEY:-$HOME/.ssh/erf_admin}" -o IdentityAgent=none -o IdentitiesOnly=yes -o LogLevel=ERROR)
lab_ssh=("${ssh_keyed[@]}" -o BatchMode=yes -o ConnectTimeout=10
  -o "UserKnownHostsFile=${ERF_FLEET:-$HOME/projects/github/elsmr/erf-fleet}/known_hosts")
lab_host=${ERF_LAB:-admin@lab.local}

# ssh hands its arguments to a shell on the other side.
quoted() { printf '%q ' "$@"; }
# ERF_LAB=localhost: this machine does what lab does otherwise.
lab() {
  if [ "$lab_host" = localhost ]; then sudo env "PATH=$PATH" "$@"; else "${lab_ssh[@]}" "$lab_host" "$(quoted sudo "$@")"; fi
}

# target_host and target_ssh are how to get to the box's sshd, for checks that log in themselves.
case $target in
  lima:*)
    host_config=dev/lima-host.nix
    target_host=127.0.0.1
    target_ssh=(-p "$(limactl list --format '{{.SSHLocalPort}}' "$target_name")")
    on_box() { limactl shell --workdir / "$target_name" -- sudo "$@"; }
    ;;
  # For dev/lab-vm.sh: lab itself.
  lab:) ;;
  lab:*)
    host_config=dev/test-vm.nix
    target_host=127.0.0.1
    target_port=$(lab cat "/var/lib/erf-test/$target_name.port" </dev/null) || { echo "no test VM $target_name on lab; see dev/lab-vm.sh" >&2; exit 1; }
    # Every VM has a new host key; the way there is through lab, whose key is known.
    target_ssh=(-p "$target_port")
    [ "$lab_host" = localhost ] ||
      target_ssh+=(-o "ProxyCommand=$(quoted "${lab_ssh[@]}" -W "127.0.0.1:$target_port" "$lab_host")")
    on_box() {
      "${ssh_keyed[@]}" "${target_ssh[@]}" -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=8 \
        -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
        "admin@$target_host" "$(quoted sudo "$@")"
    }
    ;;
  ssh:*)
    host_config=dev/test-vm.nix
    target_host=${target_name#*@}
    target_ssh=()
    on_box() { /usr/bin/ssh -o ConnectTimeout=10 -o ServerAliveInterval=5 "$target_name" "$(quoted sudo "$@")"; }
    # The checks replace what is in /etc/nixos.
    on_box bash -c '[ -z "$(ls -A /etc/nixos 2>/dev/null)" ] || grep -qs path:/var/lib/erf-src /etc/nixos/flake.nix' ||
      { echo "$target_name is not a test box (or not reachable): its /etc/nixos is not from checks/01" >&2; exit 1; }
    ;;
  *) echo "ERF_TARGET is lima:<vm>, lab:<vm> or ssh:<user@host>, not $target" >&2; exit 1 ;;
esac

boot_id() { on_box cat /proc/sys/kernel/random/boot_id 2>/dev/null </dev/null; }
# wait_for_box [boot id it had before]
wait_for_box() {
  local id
  for _ in $(seq 100); do
    id=$(boot_id) && [ "$id" != "${1:-}" ] && return
    sleep 2
  done
  echo "FAIL: $target does not come back" >&2; return 1
}

# tunnel <port here> <port on the box>: until it is killed, or the box goes away.
tunnel() {
  exec "${ssh_keyed[@]}" "${target_ssh[@]}" -N -L "127.0.0.1:$1:localhost:$2" -o ExitOnForwardFailure=yes -o ConnectTimeout=10 \
    -o ServerAliveInterval=5 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null "admin@$target_host"
}

reboot_box() {
  local before
  case $target in
    lima:*) limactl stop "$target_name" >/dev/null 2>&1; limactl start "$target_name" >/dev/null 2>&1 ;;
    # A moment later: when it goes down before this session has closed, ssh waits two minutes for it.
    *) before=$(boot_id); on_box systemd-run -q --on-active=1 --timer-property=AccuracySec=100ms systemctl reboot; wait_for_box "$before" ;;
  esac
}

# Drops whatever the box has not written out yet.
cut_power() {
  case $target in
    lima:*) limactl stop -f "$target_name" >/dev/null 2>&1; limactl start "$target_name" >/dev/null 2>&1 ;;
    lab:*) lab systemctl kill -s KILL "erf-test-$target_name"; wait_for_box ;;
    ssh:*) on_box bash -c 'echo b > /proc/sysrq-trigger' >/dev/null 2>&1 || true; wait_for_box ;;
  esac
}

# <command on the box> | cut_power_on_cue: cuts when it prints "cue". Waiting for it to end would take too long: a box in
# the middle of a switch needs a second to close a session.
cut_power_on_cue() {
  local line
  while IFS= read -r line; do
    [ "$line" != cue ] || { cut_power; return; }
    echo "$line"
  done
  return 1
}

# Skoop is no app of the catalog but one of lab's own, in the private fleet repo. For checks/01 to install with the rest.
fleet_skoop=${ERF_FLEET:-$HOME/projects/github/elsmr/erf-fleet}/boxes/lab/apps/skoop
give_skoop() {
  [ -d "$fleet_skoop" ] || { echo "no $fleet_skoop" >&2; return 1; }
  COPYFILE_DISABLE=1 tar --no-xattrs -cf - -C "${fleet_skoop%/*}" skoop |
    on_box bash -c 'mkdir -p /etc/nixos/apps && tar --no-same-owner -xf - -C /etc/nixos/apps'
}

# source_tar: this worktree as it is, without what git ignores. With ERF_FILE, a release's erf.tar.gz: that, and from the
# worktree only what a release leaves out and the checks need.
source_tar() (
  cd "$repo"
  if [ -n "${ERF_FILE:-}" ]; then
    dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
    chmod 755 "$dir"
    tar -xzf "$ERF_FILE" --strip-components=1 -C "$dir" && cp -r checks dev "$dir" && COPYFILE_DISABLE=1 tar --no-xattrs -C "$dir" -cf - .
    exit
  fi
  git ls-files -zco --exclude-standard | while IFS= read -r -d '' file; do [ ! -e "$file" ] || printf '%s\0' "$file"; done |
    COPYFILE_DISABLE=1 tar --no-xattrs --null -T - -cf -
)
# unpack <directory>: replaces it, on the other side.
unpack='set -e; rm -rf "$0.new"; mkdir -p "$0.new"; tar --no-same-owner -xf - -C "$0.new"; rm -rf "$0"; mv "$0.new" "$0"'
sync_source() { source_tar | on_box bash -c "$unpack" /var/lib/erf-src; }

# For scripts on the box. d <app> <docker arguments>: as whoever controls the app's Docker, so without what compose.ts
# refuses.
realm_lib='
export NIX_CONFIG="experimental-features = nix-command flakes"
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#{jq.bin,nftables,docker-client,btrfs-progs.out} | sed "s|$|/bin|" | paste -sd:)
d() {
  local user=erf-$1 uid; uid=$(id -u $user); shift
  runuser -u $user -- env DOCKER_HOST=unix:///run/user/$uid/docker.sock DOCKER_CONFIG=/var/empty docker "$@"
}
# ask_update <version> <url> <narHash>: tells erf-apply to go there.
ask_update() {
  printf "{ \"version\": \"%s\", \"url\": \"%s\", \"narHash\": \"%s\" }" "$@" > /var/lib/erf/.update
  mv /var/lib/erf/.update /var/lib/erf/update
}
# impatient: until `patient` or a restart, erf-apply and backups wait a third of the time for what does not come. Only where
# something is meant to fail: what works on a slow machine needs all of it.
impatient() {
  local unit dir
  for unit in erf-apply erf-backup erf-backup-config; do
    dir=/run/systemd/system/$unit.service.d; mkdir -p $dir
    printf "[Service]\nEnvironment=ERF_PATIENCE=0.33\n" > $dir/patience.conf
  done
  systemctl daemon-reload
}
patient() { rm -f /run/systemd/system/*.service.d/patience.conf; systemctl daemon-reload; }
slice() { echo /sys/fs/cgroup/user.slice/user-$(id -u erf-$1).slice; }
# image <busybox|older|jackett>: from dev/test-registry.nix, which gets it from the internet the first time.
image() {
  local digest=/var/lib/erf-check/$1 from copy="docker://localhost:5999/check/$1:1" skopeo
  if [ ! -s $digest ]; then
    case $1 in
      # The official ones, but not from Docker Hub: that refuses an address that asks often.
      busybox) from=public.ecr.aws/docker/library/busybox:1.37 ;;
      older) from=public.ecr.aws/docker/library/busybox:1.36 ;;
      # lscr.io only points there, and sometimes takes for ever.
      jackett) from=ghcr.io/$(sed -n "s/.*image: lscr.io.\([^:]*\):[^@]*\(@.*\)/\1\2/p" /var/lib/erf-src/apps/jackett/compose.yml) ;;
    esac
    skopeo=$(nix build --no-link --print-out-paths nixpkgs#skopeo.out)/bin/skopeo
    $skopeo --insecure-policy --command-timeout 5m copy -q --all --retry-times 5 --dest-tls-verify=false docker://$from $copy >&2 || return
    mkdir -p ${digest%/*}
    # Of the list with every architecture, which is what an app refers to.
    $skopeo inspect --raw --tls-verify=false $copy > $digest.raw || return
    sha256sum < $digest.raw | sed "s/^/sha256:/; s/ .*//" > $digest.tmp; mv $digest.tmp $digest
  fi
  echo "localhost:5999/check/$1@$(cat $digest)"
}
'

# For the stories, after realm_lib: what someone does in the dashboard, asked as a browser does.
story_lib='
set -Eeuo pipefail
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
fail() { echo "FAIL: $1"; journalctl -u erf-apply -u "erf-backup*" -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
since=$SECONDS
# did <what>: since the last one
did() { echo "ok: Ann $1 ($((SECONDS - since)) s)"; since=$SECONDS; }
until_true() { for _ in $(seq 900); do ! "$@" || return 0; sleep 0.2; done; fail "never: $*"; }
settled() {
  local end=$((SECONDS + 900))
  while [ -e /var/lib/erf/inflight.json ] || [ -e /var/lib/erf/update ] || [ -n "$(ls /run/erf/requests)" ]; do
    [ $SECONDS -lt $end ] || fail "erf-apply does not finish"; sleep 0.2
  done
}
# ann <path> [JSON]: prints the status code; the answer is in /tmp/body.
ann() { curl -s -m 30 -o /tmp/body -w "%{http_code}" -b /root/ann -c /root/ann -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: ${proof-}" -H "Content-Type: application/json" ${2:+-d "$2"} "localhost/api/$1"; }
# does <path> [JSON]
does() { local code; code=$(ann "$@"); [[ $code = 20[02] ]] || fail "$1 returned $code: $(cat /tmp/body)"; }
# sees <path> <jq condition>
sees() { [ "$(ann $1)" = 200 ] && [ "$(jq -r "$2" /tmp/body)" = true ]; }
# claims [password]
claims() {
  erf people remove --all --yes; rm -f /root/ann
  does codes/use "{\"code\":\"$(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}")\",\"password\":\"${1:-correct horse battery}\",\"name\":\"Ann\",\"device\":\"laptop\"}"
}
# With her password once more, which some changes ask for.
confirms() { does password/confirm "{\"password\":\"correct horse battery\"}"; proof=$(jq -r .proof /tmp/body); }
# acts <app> <action>
acts() {
  does apps/$1/$2 "{}"; until_true sees apps ".apps.$1.busy == null"
  sees apps ".apps.$1.failure == null" || fail "$2 $1: $(jq -c .apps.$1.failure /tmp/body)"
}
# write_app <directory> <port> <image> <command> [lines for app.toml]
write_app() {
  local id=${1##*/}; mkdir -p $1
  printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "uid = $((40000 + $2))" "name = \"$id\"" "ports.web.port = $2" "startTimeout = 60" "${5:-}" > $1/app.toml
  cat > $1/compose.yml <<YML
name: $id
services:
  web:
    image: $3
    restart: unless-stopped
    command: ["sh", "-c", "$4"]
    ports: ["$2:$2"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "$2"], interval: 2s }
    stop_grace_period: 1s
YML
}
# With what changed in the settings of the box.
switch() {
  git -C /etc/nixos add -A; git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost commit -qm "box: a check"
  nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "the switch failed"; }
}
in_app() { local app=$1; shift; d $app exec $app-web-1 "$@"; }
# For backups: somewhere else, as far as the box knows. The unit is gone after a restart.
serves_place() {
  mkdir -p /var/lib/check-s3/box
  systemd-run -q --unit=check-s3 $(nix build --no-link --print-out-paths nixpkgs#rclone.out)/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-s3
  until_true curl -s -o /dev/null localhost:9024
}
chooses_place() {
  serves_place; confirms
  does backups/places/away/save "{\"place\":{\"kind\":\"s3\",\"endpoint\":\"http://127.0.0.1:9024\",\"bucket\":\"box\"},\"secret\":\"key:secret\"}"
  until_true sees backups ".setup.state | . == \"done\" or . == \"failed\""
  sees backups ".setup | .state == \"done\" and .warning == null" || fail "the place does not work: $(jq -c .setup /tmp/body)"
}
'

# An address with a certificate of our own, after story_lib: 103-https.sh checks how the box gets one.
read -r -d '' own_address_lib <<'EOL' || true
domain=lab.brabo.test me=10.66.9.1 ca=/var/lib/erf/tls/box.pem
# Another device at home, as check-home. Again after a restart.
is_home() {
  ip netns add check-home 2>/dev/null || true
  ip link add checkhome type veth peer name eth0 netns check-home 2>/dev/null || true
  ip addr replace $me/24 dev checkhome; ip link set checkhome up
  ip -n check-home addr replace 10.66.9.2/24 dev eth0; ip -n check-home link set eth0 up
}
certifies() {
  $(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout /tmp/own.key -out /tmp/own.pem -days 30 -subj /CN=$domain -addext "subjectAltName=DNS:$domain,DNS:*.$domain" 2>/dev/null
  cat /tmp/own.pem /tmp/own.key > $ca; chgrp caddy $ca; chmod 640 $ca; rm /tmp/own.pem /tmp/own.key
}
EOL
own_address_lib+=$'\n'

# An address with HTTPS, after story_lib: a home network on the box, and a Cloudflare, DNS server and Let's Encrypt for it.
read -r -d '' names_lib <<'EOL' || true
domain=lab.brabo.test ca=/tmp/https/ca.pem me=10.66.9.1 me6=fd66:9::1 key=right-key-for-brabo-test
# tries <domain> <key> [more JSON]: with the password typed just now.
tries() { confirms; does address/on "{\"domain\":\"$1\",\"key\":\"$2\"${3:-}}"; }
is_state() { sees address ".state == \"$1\""; }
reaches() { until_true sees address ".state == \"$1\" or .state == \"failed\""; is_state $1 || fail "not $1: $(cat /tmp/body)"; }
# From another device at home.
home() { ip netns exec check-home curl -sS -m 20 --cacert $ca --resolve "$domain:443:$me" --resolve "$domain:80:$me" --resolve "echo.$domain:443:$me" --resolve "front.$domain:443:$me" --resolve "none.$domain:443:$me" "$@"; }
serves_names() {
  dir=/tmp/https; rm -rf $dir /tmp/revoked; mkdir -p $dir
  ip netns add check-home 2>/dev/null || true
  ip link add checkhome type veth peer name eth0 netns check-home 2>/dev/null || true
  ip addr replace $me/24 dev checkhome; ip link set checkhome up
  ip addr replace $me6/64 dev checkhome nodad; ip -n check-home addr replace fd66:9::2/64 dev eth0 nodad
  ip -n check-home addr replace 10.66.9.2/24 dev eth0; ip -n check-home link set eth0 up

  bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
  pebble=$(nix build --no-link --print-out-paths nixpkgs#pebble)/bin/pebble
  $(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=pebble \
    -addext "subjectAltName=IP:127.0.0.1" -keyout $dir/key.pem -out $dir/cert.pem 2>/dev/null
  echo '{"pebble":{"listenAddress":"127.0.0.1:14000","managementListenAddress":"127.0.0.1:15000","certificate":"/tmp/https/cert.pem","privateKey":"/tmp/https/key.pem","httpPort":5002,"tlsPort":5001}}' > $dir/pebble.json
  cp /etc/resolv.conf $dir/resolv.conf
  systemctl stop check-names check-pebble 2>/dev/null || true
  systemd-run -q --collect --unit=check-names $bun /var/lib/erf-src/checks/103-names.mts "$(sed -nE "s/^nameserver ([0-9.]+)$/\1/p" /etc/resolv.conf | head -n 1)" $dir/records.json
  systemd-run -q --collect --unit=check-pebble -E PEBBLE_VA_NOSLEEP=1 $pebble -config $dir/pebble.json -dnsserver 127.0.0.1:5533
  until_true curl -sf --cacert $dir/cert.pem -o $dir/root.pem https://127.0.0.1:15000/roots/0
  cat /etc/ssl/certs/ca-certificates.crt $dir/root.pem > $ca
  for unit in erf-address erf-address-ask@ erf-apply; do
    mkdir -p /run/systemd/system/$unit.service.d
    printf "[Service]\nEnvironment=%s\n" "LEGO_SERVER=https://127.0.0.1:14000/dir LEGO_CA_CERTIFICATES=$dir/cert.pem LEGO_DNS_RESOLVERS=127.0.0.1:5534,127.0.0.1:5533 LEGO_DNS_PROPAGATION_DISABLE_ANS=true CLOUDFLARE_BASE_URL=http://127.0.0.1:8053 SSL_CERT_FILE=$ca" > /run/systemd/system/$unit.service.d/check.conf
  done
  systemctl daemon-reload
}
EOL
names_lib+=$'\n'

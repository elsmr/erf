#!/usr/bin/env bash
# Help from outside: the person who set up the box gets in over SSH and nothing else, only while it is on, for a day at most.
# On the test box, in a network of its own with a public address: a Headscale instead of Tailscale, and that person's
# computer. The network's rules allow everything at first, as the box has to hold without them.
# Not covered: Tailscale's own servers, other home routers, a machine that sleeps.
# It changes the box's clock, cuts its power and hands it over at the end. Not for lima:, which `erf deploy` can't reach.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }
[[ $target != lima:* ]] || fail "not on a Lima box"
PATH=$PATH:/nix/var/nix/profiles/default/bin
export NIX_CONFIG="extra-experimental-features = nix-command flakes"

work=$(mktemp -d "$(cd "${TMPDIR:-/tmp}" && pwd -P)/erf-check-19.XXXX")
forward=
cleanup() { [ -z "$forward" ] || kill "$forward" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT
root() { on_box bash -euo pipefail -c ". /var/lib/erf-check/help/lib.sh; $1"; }

# --- the box, in a fleet of its own ---

to_box=("${ssh_keyed[@]}" "${target_ssh[@]}" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ExitOnForwardFailure=yes -o ServerAliveInterval=5)
# Again after each restart of the box.
(
  trap 'kill $!; exit' TERM
  while :; do
    "${to_box[@]}" -N -L 127.0.0.1:2219:127.0.0.1:22 -L 127.0.0.1:2220:198.51.100.1:2222 "admin@$target_host" 2>/dev/null & wait $! || true
    sleep 2 & wait $!
  done
) & forward=$!
name=$(on_box hostname)
direct="--target 127.0.0.1:2219"
outside="--target 127.0.0.1:2220"
erf() {
  local command=$1; shift
  GIT_CONFIG_GLOBAL=$work/gitconfig ERF_FLEET=$work/fleet ERF_SECRETS=$work/secrets ERF_UNDO_MINUTES=5 "$repo/cli/erf.ts" "$command" "$name" "$@"
}
printf '[user]\nname = erf\nemail = erf@localhost\n' > "$work/gitconfig"
box=$work/fleet/boxes/$name

on_box bash -euo pipefail -c 'mkdir -p /var/lib/erf-check/help; cat > /var/lib/erf-check/help/lib.sh' <<'BOX'
export NIX_CONFIG="experimental-features = nix-command flakes"
dir=/var/lib/erf-check/help
cd $dir
fail() { echo "FAIL: $1"; exit 1; }
if [ ! -e $dir/tools ]; then
  nix build --out-link $dir/tools --impure --expr 'with (builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem};
    buildEnv { name = "tools"; paths = [ headscale tailscale openssl.bin socat jq nftables tcpdump busybox ]; pathsToLink = [ "/bin" ]; ignoreCollisions = true; }'
fi
PATH=/run/current-system/sw/bin:$PATH:$dir/tools/bin
export SSL_CERT_FILE=$dir/cert.pem
hs() { headscale -c $dir/headscale.yaml "$@"; }
# helper <tailscale's arguments>: on the computer of the person who helps.
helper() { timeout ${limit:-70} ip netns exec erf-out tailscale --socket=$dir/helper/socket "$@"; }
box() { timeout 10 tailscale --socket=/run/erf-help/socket "$@"; }
box_ip() { hs nodes list -o json | jq -r 'map(select(.given_name | startswith("'$(hostname)'"))) | last | .ip_addresses[0]'; }
helper_ip() { helper ip -4; }
# Whether that computer gets an answer from a port of the box.
reach() { (sleep 4) | limit=10 helper nc "$1" "$2" 2>/dev/null | head -c 5 | grep -q .; }
help_ssh() {
  ip netns exec erf-out ssh -F none -i $dir/id -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
    -o ConnectTimeout=30 -o "ProxyCommand=$dir/tools/bin/tailscale --socket=$dir/helper/socket nc %h %p" "$@"
}
policy() { cp $dir/policy-$1.json $dir/policy.json; systemctl kill -s HUP check-headscale; sleep 3; }
is_off() { [ "$(systemctl show -P ActiveState erf-help)" = inactive ] && ! pgrep -u erf-help > /dev/null; }
# listen <seconds>: what the box sends to or gets from the internet.
listen() { timeout $1 tcpdump -i erfout -l -nn "host 198.51.100.1 and not port 2222 and not arp" > packets 2>/dev/null || true; }
# From something that is up since the box started: the clock changes here.
uptime_now() { cut -d. -f1 /proc/uptime; }

# The internet, with a public address. All of it is gone after a restart.
outside() {
  ip netns add erf-out
  ip link add erfout address 02:00:00:00:00:21 type veth peer name eth0 netns erf-out
  ip addr add 198.51.100.2/24 dev erfout; ip link set erfout up
  ip -n erf-out addr add 198.51.100.1/24 dev eth0; ip -n erf-out link set eth0 up; ip -n erf-out link set lo up
  local run="systemd-run -q --collect -p NetworkNamespacePath=/run/netns/erf-out -E SSL_CERT_FILE=$dir/cert.pem"
  $run --unit=check-headscale $dir/tools/bin/headscale -c $dir/headscale.yaml serve
  mkdir -p $dir/helper
  $run --unit=check-helper $dir/tools/bin/tailscaled --tun=userspace-networking --port=0 --statedir=$dir/helper --socket=$dir/helper/socket --no-logs-no-support
  # Something that answers, on that person's computer and in this home.
  $run --unit=check-helper-web -E PATH=$PATH $dir/tools/bin/socat TCP-LISTEN:8080,fork,reuseaddr 'SYSTEM:echo hello; sleep 2'
  ip netns add erf-home
  ip link add erfhome address 02:00:00:00:00:22 type veth peer name eth0 netns erf-home
  ip addr add 10.66.0.1/24 dev erfhome; ip link set erfhome up
  ip -n erf-home addr add 10.66.0.2/24 dev eth0; ip -n erf-home link set eth0 up; ip -n erf-home link set lo up
  systemd-run -q --collect --unit=check-home-web -p NetworkNamespacePath=/run/netns/erf-home -E PATH=$PATH $dir/tools/bin/socat TCP-LISTEN:8080,fork,reuseaddr 'SYSTEM:echo hello; sleep 2'
  # On the box, only for the box itself.
  systemd-run -q --collect --unit=check-box-web -E PATH=$PATH $dir/tools/bin/socat TCP-LISTEN:8099,bind=127.0.0.1,fork,reuseaddr 'SYSTEM:echo hello; sleep 2'
  for _ in $(seq 30); do ! hs users list > /dev/null 2>&1 || break; sleep 1; done
}
BOX

root '
systemctl restart systemd-timesyncd; systemctl stop "check-*" erf-help 2>/dev/null || true; ip netns del erf-out 2>/dev/null || true; ip netns del erf-home 2>/dev/null || true
! mountpoint -q /mnt/box || umount /mnt/box
rm -rf helper db.sqlite* *.key /var/lib/erf-help /var/lib/erf/help.json
[ -e id ] || ssh-keygen -q -t ed25519 -N "" -f id
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout tls.pem -out cert.pem -days 3650 -subj /CN=check -addext subjectAltName=IP:198.51.100.1 2>/dev/null
# What it offers the box: names of its own, and with the route below a way into another network.
cat > headscale.yaml <<Y
server_url: https://198.51.100.1
listen_addr: 198.51.100.1:443
metrics_listen_addr: 127.0.0.1:9090
grpc_listen_addr: 127.0.0.1:50443
tls_cert_path: $dir/cert.pem
tls_key_path: $dir/tls.pem
noise: { private_key_path: $dir/noise.key }
prefixes: { v4: 100.64.0.0/10, v6: fd7a:115c:a1e0::/48, allocation: sequential }
derp:
  server: { enabled: true, region_id: 999, region_code: check, region_name: check, stun_listen_addr: "198.51.100.1:3478", private_key_path: $dir/derp.key, automatically_add_embedded_derp_region: true, verify_clients: true, ipv4: 198.51.100.1 }
  urls: []
  paths: []
  auto_update_enabled: false
database: { type: sqlite, sqlite: { path: $dir/db.sqlite } }
policy: { mode: file, path: $dir/policy.json }
dns: { magic_dns: true, override_local_dns: true, base_domain: check.example, nameservers: { global: [ 198.51.100.1 ] } }
unix_socket: $dir/headscale.sock
disable_check_updates: true
logtail: { enabled: false }
Y
echo "{ \"tagOwners\": { \"tag:box\": [\"helper@\"] }, \"acls\": [ { \"action\": \"accept\", \"src\": [\"*\"], \"dst\": [\"*:*\"] } ] }" > policy-open.json
# What the real account gets.
echo "{ \"tagOwners\": { \"tag:box\": [\"helper@\"] }, \"acls\": [ { \"action\": \"accept\", \"src\": [\"helper@\"], \"dst\": [\"tag:box:22\"] } ] }" > policy-real.json
cp policy-open.json policy.json
outside
hs users create helper > /dev/null
helper up --login-server=https://198.51.100.1 --auth-key=$(hs preauthkeys create -u 1 -o json | jq -r .key) --hostname=computer --accept-routes --timeout=60s
'
key=$(on_box cat /var/lib/erf-check/help/id.pub)

mkdir "$work/secrets"
erf new > /dev/null
{
  echo '{ lib, ... }: {'
  echo '  imports = [ ./test-vm.nix ];'
  echo '  erf.help.server = "https://198.51.100.1";'
  echo '  systemd.services.erf-help.environment.SSL_CERT_FILE = "/var/lib/erf-check/help/cert.pem";'
  echo "  erf.admin.authorizedKeys = [ \"$key\" ];"
  echo '  environment.etc.check-19.text = "one";'
  echo '}'
} > "$box/host.nix"
# The VM's own hardware, which a real box has in facter.json.
cp "$repo/dev/test-vm.nix" "$repo/dev/test-registry.nix" "$box/"
# As in checks/13: a commit that does not exist, so that only what deploy brings can be used.
mkdir "$work/erf"; source_tar | tar -xf - -C "$work/erf"
perl -pi -e "s|github:elsmr/erf|path:$work/erf|" "$box/flake.nix"
nix flake lock "path:$box" 2>/dev/null
perl -pi -e "s|path:$work/erf|github:elsmr/erf|" "$box/flake.nix"
jq --arg rev "$(openssl rand -hex 20)" '.nodes.erf |= (.original = { type: "github", owner: "elsmr", repo: "erf" }
  | .locked = { type: "github", owner: "elsmr", repo: "erf", rev: $rev,
      lastModified: .locked.lastModified, narHash: .locked.narHash })' "$box/flake.lock" > "$work/lock"
mv "$work/lock" "$box/flake.lock"
COPYFILE_DISABLE=1 tar --no-xattrs -cf - -C "$box" . | on_box bash -euo pipefail -c 'rm -rf /etc/nixos; mkdir -p /etc/nixos; cd /etc/nixos; tar --no-same-owner -xf -
  echo "# Before the first deploy." >> host.nix; git init -q -b master; git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: install"'
echo "$name.local,$name.internal $(on_box cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)" > "$work/fleet/known_hosts"
on_box git -C /etc/nixos rev-parse HEAD > "$box/.pulled"
GIT_CONFIG_GLOBAL=$work/gitconfig git -C "$work/fleet" add -A; GIT_CONFIG_GLOBAL=$work/gitconfig git -C "$work/fleet" commit -qm "a box"
erf deploy $direct > "$work/out" 2>&1 || fail "the first deploy: $(tail -n 5 "$work/out")"
edit() { perl -pi -e "$1" "$box/host.nix"; }

# --- joining ---

root '
fails() { ! out=$("$@" 2>&1) || fail "this works: $*"; }
fails erf-help start; grep -q "not prepared" <<<"$out" || fail "starts without having joined: $out"
hs preauthkeys create -u 1 -o json | jq -r .key > untagged
! out=$(erf-help join < untagged 2>&1) && grep -q "no tag" <<<"$out" || fail "joins as a device of the person who helps: $out"
[ ! -e /var/lib/erf-help ] && [ ! -e /var/lib/erf-help.new ] && is_off || fail "that leaves something"

# As the installer does it: from outside the box, in its files. There it has no /run and no systemd.
hs preauthkeys create --tags tag:box -o json | jq -r .key > key
mkdir -p /mnt/box; mount --bind / /mnt/box
nixos-enter --root /mnt/box --silent -c "erf-help join" < key || fail "could not join"
umount /mnt/box
[ "$(stat -c %a /var/lib/erf-help)" = 700 ] || fail "everyone can read what it keeps"
[ ! -e /var/lib/erf-help.new ] && is_off || fail "joining leaves something"
before=$(sha256sum /var/lib/erf-help/tailscaled.state)
! erf-help join < key 2> /dev/null || fail "the key works twice"
[ "$(sha256sum /var/lib/erf-help/tailscaled.state)" = "$before" ] || fail "joining in vain breaks what was there"
! grep -rqsF -f key /etc /run /tmp /root /home /var --exclude-dir=erf-check || fail "the key it joined with is on the box"
! journalctl -o cat | grep -qF -f key || fail "the key it joined with is in the log"
'
ok "joins once, with a key that has a tag and is nowhere afterwards"

# --- off ---

root '
for how in WantedBy RequiredBy TriggeredBy UpheldBy; do [ -z "$(systemctl show -P $how erf-help)" ] || fail "something starts it: $how"; done
erf-help status | grep -q "^Off" || fail "says: $(erf-help status)"
is_off || fail "something runs"
listen 30
! grep -q IP packets || fail "connects while it is off: $(cat packets)"
[ "$(hs nodes list -o json | jq -r "map(select(.given_name == \"computer\" | not)) | last | .online // false")" = false ] || fail "the account sees it"
'
ok "off: nothing runs and nothing connects"

# --- on ---

root '
look() { ip -br link; ip route show table all | sed "s/ expires [0-9]*sec//"; ip rule; ip -6 rule; cat /etc/resolv.conf; }
helper set --advertise-routes=10.99.0.0/24 --advertise-exit-node; hs nodes approve-routes -i 1 -r 10.99.0.0/24,0.0.0.0/0,::/0 > /dev/null
look > look-before
listen 10 & erf-help start > said; wait $!; grep -q IP packets || fail "control: does not see that it connects"
grep -q "^On until" said && ! grep -q "not connected" said || fail "says: $(cat said)"
look | diff look-before - || fail "it takes a route or DNS from outside"
ip=$(box_ip)
[ "$(help_ssh admin@$ip sudo id -un)" = root ] || fail "no SSH from outside"
out=$(help_ssh -o PubkeyAuthentication=no admin@$ip true 2>&1) && fail "in without a key" || true
[[ $out == *"(publickey)"* ]] || fail "SSH takes more than keys: $out"

# All of this is allowed in the account.
reach $ip 22 || fail "cannot test which ports answer"
for port in 80 8099 5999 53; do ! reach $ip $port || fail "port $port is open from outside"; done
# What a Tailscale that was taken over could reach from here.
as() { setpriv --reuid=erf-help --clear-groups timeout 5 bash -c "</dev/tcp/$1/$2" 2>/dev/null; }
as 127.0.0.1 22 || fail "its user cannot reach SSH"
for to in 10.66.0.2/8080 10.66.0.1/22 127.0.0.1/80 198.51.100.2/22; do ! as ${to%/*} ${to#*/} || fail "its user reaches $to"; done
# Control: it is the rules on the box that refuse.
nft delete table inet erf_help
reach $ip 8099 && as 10.66.0.2 8080 && as 10.66.0.1 22 || fail "control: not reachable without the rules either"
systemctl restart erf-help; for _ in $(seq 30); do ! reach $ip 22 || break; sleep 1; done
! reach $ip 8099 || fail "it starts without its rules"
'
ok "on: SSH by key, and no other port, device or route, whatever the account allows"

root '
ip=$(box_ip) to=$(helper_ip)
answers() { (sleep 4) | box nc $to 8080 2>/dev/null | grep -q hello; }
answers || fail "control: with all allowed, root on the box cannot reach the computer that helps"
! runuser -u nobody -- $dir/tools/bin/tailscale --socket=/run/erf-help/socket status > /dev/null 2>&1 || fail "everyone on the box can use it"
! curl -s -m 5 --http0.9 -o /dev/null http://$to:8080 || fail "programs on the box reach the computer that helps"
policy real
! answers || fail "root on the box reaches the computer that helps"
! (sleep 4) | box nc 10.99.0.1 80 2>/dev/null | grep -q . || fail "root on the box reaches a network behind it"
[ "$(help_ssh admin@$ip sudo id -un)" = root ] || fail "no SSH with the rules of the real account"
'
ok "the box can't reach the other side"

# --- erf deploy, from this computer and through there ---

root 'ip=$(box_ip); systemd-run -q --collect --unit=check-way-in -p NetworkNamespacePath=/run/netns/erf-out $dir/tools/bin/socat TCP-LISTEN:2222,bind=198.51.100.1,fork,reuseaddr "EXEC:$dir/tools/bin/tailscale --socket=$dir/helper/socket nc $ip 22"
systemctl show -P MainPID erf-help > pid-before'
sleep 1
edit 's|"one"|"two"|'
erf deploy $outside > "$work/out" 2>&1 || fail "no deploy from outside: $(tail -n 5 "$work/out")"
root '[ "$(cat /etc/check-19)" = two ] || fail "the deploy from outside changed nothing"
[ "$(systemctl show -P MainPID erf-help)" = "$(cat pid-before)" ] || fail "a deploy starts it again, so a new day"
systemctl reload firewall; reach $(box_ip) 22 || fail "gone after the firewall loads again"
erf-help stop | grep -q ^Off && is_off || fail "does not stop"
! reach $(box_ip) 22 || fail "still in after erf-help stop"'
ok "erf deploy from outside; erf-help stop"

# --- from the dashboard ---

root '
good="correct horse battery" proof=
asked() { curl -s -o body -w "%{http_code}" -b $1 -c $1 -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: $proof" -H "Content-Type: application/json" "${@:3}" localhost/api/$2; }
get() { asked $1 $2; }
post() { local json=${3:-}; asked $1 $2 -d "${json:-"{}"}"; }
expect() { local got; got=$("${@:3}"); [ "$got" = "$1" ] || fail "$2: $got instead of $1: $(cat body)"; }
now() { get member apps > /dev/null; jq -r ".help${1:-}" body; }
rm -f admin member; erf people remove --all > /dev/null
code=$(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}")
expect 200 "an Admin" post admin codes/use "{\"code\":\"$code\",\"password\":\"$good\",\"name\":\"Ann\",\"device\":\"check\"}"
proof=$(jq -r .proof body)
expect 200 "adding a Member" post admin people/add "{\"name\":\"Ben\"}"
expect 200 "the Member" post member codes/use "{\"code\":\"$(jq -r .code body)\",\"password\":\"$good\",\"device\":\"check\"}"
sure() { post $1 password/confirm "{\"password\":\"$good\"}" > /dev/null; proof=$(jq -r .proof body); }

rm -f /var/lib/erf/help.json
expect 200 "what it is" get admin help
[ "$(jq -c "[.isPrepared, .again]" body)" = "[true,null]" ] && jq -e ".keys | length > 0" body > /dev/null || fail "says: $(cat body)"
sure member
for what in start stop; do expect 403 "a Member, $what" post member help/$what; done
expect 403 "a Member, whose keys" get member help
proof=; expect 403 "with only the cookie" post admin help/start
[ "$(jq -r .code body)" = password-needed ] || fail "does not ask for the password"
[ "$(now)" = null ] && is_off || fail "on without the password"
sure admin; expect 200 "asking for help" post admin help/start
for _ in $(seq 30); do [ "$(now .isConnected)" != true ] || break; sleep 1; done
[ "$(now .isConnected)" = true ] || fail "a Member does not see that it is on: $(cat body)"
left=$(($(now .until) - $(date +%s))); [ $left -gt 86000 ] && [ $left -le 86400 ] || fail "ends in $left seconds"
help_ssh admin@$(box_ip) true || fail "no SSH after asking on the page"
# No internet.
ip link set erfout down
for _ in $(seq 200); do [ "$(now .isConnected)" = true ] || break; sleep 1; done
[ "$(now .isConnected)" = false ] || fail "says it is connected without internet"
ip link set erfout up
proof=; expect 200 "stopping without the password" post admin help/stop
[ "$(now)" = null ] && is_off || fail "still on after stopping"
'
ok "an Admin starts it with the password and stops it without; everyone sees it"

root '
as_erf() { runuser -u erf -- "$@" 2>&1; }
ask() { printf -- "$1\n" | runuser -u ${2:-erf} -- $dir/tools/bin/socat -t 60 - UNIX-CONNECT:/run/erf-help-ask.sock 2>/dev/null; }
# Systemd itself refuses a transient unit only because the real one has a file. For help, polkit has to refuse it first.
transient() {
  local how unit out
  for how in "" "--property=User=root" "--slice=system.slice" "--no-block --job-mode=replace" "--on-active=1s"; do
    ! out=$(as_erf systemd-run --no-ask-password --unit=erf-help.service $how touch $dir/ran) && grep -q "Access denied" <<<"$out" || fail "the dashboard may run anything as erf-help, $1, $how: $out"
    ! as_erf systemd-run --no-ask-password --unit=erf-backup.service $how touch $dir/ran > /dev/null || fail "the dashboard may run anything as erf-backup, $how"
  done
  for unit in erf-help erf-backup; do
    ! as_erf varlinkctl call /run/systemd/io.systemd.Manager io.systemd.Unit.StartTransient "{\"context\":{\"ID\":\"$unit.service\",\"Service\":{\"ExecStart\":[{\"path\":\"$dir/tools/bin/touch\",\"arguments\":[\"touch\",\"$dir/ran\"]}]}}}" > /dev/null || fail "the dashboard may run anything as $unit over Varlink"
  done
  ! as_erf systemd-run --no-ask-password --scope touch $dir/ran > /dev/null && ! as_erf systemd-run --no-ask-password true > /dev/null || fail "the dashboard may run anything"
  sleep 2; [ ! -e $dir/ran ] || fail "the dashboard ran something as root, $1"
}
rm -f ran; transient "while it is off"
[ "$(ask start)" = done ] && ! is_off || fail "the dashboard may not start it"
transient "while it is on"
pid=$(systemctl show -P MainPID erf-help)
for who in nobody erf-help; do [ -z "$(ask stop $who)" ] || fail "$who may stop it"; done
for what in restart "stop erf-help" "stopp" "start sshd.service" "\nstop" "-H x" ""; do [ -z "$(ask "$what")" ] || fail "takes: $what"; done
for verb in start stop restart try-restart reload-or-restart kill freeze reset-failed "set-property --runtime" enable "mask --runtime" "link --runtime"; do
  ! as_erf systemctl --no-ask-password $verb erf-help.service $([[ $verb != set-property* ]] || echo RuntimeMaxSec=9d) > /dev/null || fail "the dashboard may $verb it"
done
! as_erf systemctl --no-ask-password edit --runtime --stdin erf-help.service <<<"[Service]" > /dev/null || fail "the dashboard may edit it"
for what in "start erf-help-ended.service" "start erf-help-ask@x.service" "start sshd.service" "stop sshd.service" "start erf-apply.service" "stop erf-backup.service"; do
  ! as_erf systemctl --no-ask-password $what > /dev/null || fail "the dashboard may $what"
done
[ "$(systemctl show -P MainPID erf-help)" = "$pid" ] && [ -z "$(systemctl show -P DropInPaths erf-help)" ] || fail "one of those did something"
! as_erf sh -c "echo [] > /var/lib/erf/help.json" > /dev/null && ! as_erf rm -f /var/lib/erf/help.json > /dev/null || fail "the dashboard changes how long it was on"
[ "$(ask stop)" = done ] && is_off || fail "the dashboard may not stop it"
jq -e "last | .seconds < 1200" /var/lib/erf/help.json > /dev/null || fail "a few minutes count as a day: $(cat /var/lib/erf/help.json)"

# When it cannot be written down.
rm /var/lib/erf/help.json; mkdir /var/lib/erf/help.json
out=$(ask start); sleep 1
[ -z "$out" ] && is_off || fail "on without counting it, or says that it is"
rmdir /var/lib/erf/help.json

# Two days and a bit, of the last seven.
day=86400 now=$(date +%s)
echo "[{\"start\":$((now - 6 * day)),\"seconds\":$day},{\"start\":$((now - 3 * day)),\"seconds\":$day},{\"start\":$((now - day)),\"seconds\":600}]" > /var/lib/erf/help.json
ask start > /dev/null
is_off || fail "on again after more than two days of it"
[ -z "$(systemctl --failed --plain --no-legend)" ] || fail "a refused start counts as broken"
! out=$(erf-help start 2>&1) && grep -q "last 7 days" <<<"$out" && is_off || fail "erf-help starts it all the same: $out"
code=$(curl -s -o body -w "%{http_code}" --unix-socket /run/erf-dashboard/admin.sock -d "{}" localhost/api/help/start)
[ "$code $(jq -r .code body)" = "409 help-used-up" ] || fail "the page does not say that: $code $(cat body)"
rm /var/lib/erf/help.json
'
ok "the dashboard can ask root for start and stop only, runs nothing as root, and not for more than three days in seven"

# --- how it ends ---

edit 's|^  erf.help.server|  erf.help.minutes = 1;\n$&|'
erf deploy $direct > "$work/out" 2>&1 || fail "deploy: $(tail -n 5 "$work/out")"
root '
systemctl stop systemd-timesyncd
booted=$(($(date +%s) - $(uptime_now)))
# On the box: the computer that helps may take a while to notice.
signed_in() { ss -Htn state established "sport = :22 and src 127.0.0.1" | grep -q .; }
ends() {
  local since; since=$(uptime_now)
  # Right again, or certificates are not valid.
  date -s "@$((booted + since))" > /dev/null
  erf-help start > /dev/null; systemctl is-active -q erf-help || fail "does not start"
  help_ssh admin@$(box_ip) sleep 300 > /dev/null 2>&1 & session=$!
  sleep 20; signed_in || fail "nobody was in"
  eval "$1"
  while ! is_off; do [ $(($(uptime_now) - since)) -lt 75 ] || fail "still on after $(($(uptime_now) - since)) seconds: $1"; sleep 1; done
  [ $(($(uptime_now) - since)) -ge 40 ] || fail "ended after $(($(uptime_now) - since)) seconds: $1"
  sleep 3; ! signed_in || fail "the session goes on: $1"
  kill $session 2>/dev/null || true
}
ends "date -s \"-3 days\" > /dev/null"
ends "date -s \"+3 days\" > /dev/null"
ends "erf-help start > /dev/null"
[ -z "$(systemctl --failed --plain --no-legend)" ] || fail "counts as broken: $(systemctl --failed --plain --no-legend)"
# When what should end it hangs.
ends "kill -STOP \$(systemctl show -P MainPID erf-help)"
erf-help start > /dev/null; kill -KILL $(pgrep -u erf-help -x tailscaled || pgrep -u erf-help -f bin/tailscaled | tail -n 1); sleep 5
is_off || fail "after a crash it comes back, or every erf deploy undoes itself"
# What a machine that goes to sleep starts first, and in the same way.
erf-help start > /dev/null; systemd-run -q --wait --job-mode=replace-irreversibly -p Requires=sleep.target true; sleep 6
is_off || fail "goes on while the box sleeps"
'
ok "ends in time, also when the clock jumps, it hangs or it crashes"

edit '$_ = "" if /help.minutes/'
erf deploy $direct > "$work/out" 2>&1 || fail "deploy: $(tail -n 5 "$work/out")"
root 'erf-help start > /dev/null; reach $(box_ip) 22 || fail "not on before the power cut"; sync'
cut_power
root '
sleep 30; is_off || fail "on again after a power cut"
erf-help status | grep -q ^Off || fail "says: $(erf-help status)"
systemctl stop systemd-timesyncd; date -s "+63 days" > /dev/null
outside
for _ in $(seq 60); do ! helper status > /dev/null 2>&1 || break; sleep 1; done
erf-help start | grep -q "^On until" && help_ssh admin@$(box_ip) true || fail "no way in after two months off"
erf-help stop > /dev/null; systemctl start systemd-timesyncd
'
ok "off after a power cut; works again after two months"

for _ in $(seq 60); do [ $(($(on_box date +%s) - $(date +%s))) -gt 60 ] || break; sleep 2; done
echo "$name" | erf handover $direct > "$work/out" 2>&1 || fail "handover: $(tail -n 5 "$work/out")"
grep -q "help from outside" "$work/out" || fail "handover does not say that this stays"
root 'is_off || fail "on after a handover"; outside
for _ in $(seq 60); do ! helper status > /dev/null 2>&1 || break; sleep 1; done
erf-help start | grep -q "^On until" && help_ssh admin@$(box_ip) true || fail "no way in after a handover"
erf-help stop > /dev/null'
ok "works after a handover"
echo PASS

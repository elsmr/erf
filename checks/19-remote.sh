#!/usr/bin/env bash
# Access from outside: an Admin connects the box to their Tailscale with a link, and gets the dashboard and SSH there, and
# nothing else. On the test box, in a network of its own with a public address: a Headscale instead of Tailscale, and a
# computer in the same account. Its rules allow everything, as the box has to hold without them. And an app that someone
# opens to there and closes again.
# Not covered: Tailscale's own servers and sign-in page, sharing with another account, other home routers.
# It cuts the box's power. Not for lima:.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
[[ $target != lima:* ]] || { echo "FAIL: not on a Lima box"; exit 1; }
ok() { echo "ok: $1"; }
root() { on_box bash -euo pipefail -c "$realm_lib . /var/lib/erf-check/remote/lib.sh; $1"; }

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1

on_box bash -euo pipefail -c 'mkdir -p /var/lib/erf-check/remote; cat > /var/lib/erf-check/remote/lib.sh' <<'BOX'
export NIX_CONFIG="experimental-features = nix-command flakes"
dir=/var/lib/erf-check/remote
cd $dir
fail() { echo "FAIL: $1"; exit 1; }
if [ ! -e $dir/tools ]; then
  nix build --out-link $dir/tools --impure --expr 'with (builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem};
    buildEnv { name = "tools"; paths = [ headscale tailscale openssl.bin socat jq nftables busybox ]; pathsToLink = [ "/bin" ]; ignoreCollisions = true; }'
fi
PATH=/run/current-system/sw/bin:$PATH:$dir/tools/bin
export SSL_CERT_FILE=$dir/cert.pem
hs() { headscale -c $dir/headscale.yaml "$@"; }
# computer <tailscale's arguments>: on the computer outside.
computer() { timeout ${limit:-70} ip netns exec erf-out tailscale --socket=$dir/computer/socket "$@"; }
box_ip() { hs nodes list -o json | jq -r "map(select(.given_name | startswith(\"$(hostname)\"))) | last | .ip_addresses[$1]"; }
# Whether that computer gets through to a port of the box. A refusal ends at once.
reach() { (sleep 3) | limit=8 computer nc "$1" "$2" 2>/dev/null | head -c 5 | grep -q .; }
outside_ssh() {
  ip netns exec erf-out ssh -F none -i $dir/id -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
    -o ConnectTimeout=30 -o "ProxyCommand=$dir/tools/bin/tailscale --socket=$dir/computer/socket nc %h %p" "$@"
}
good="correct horse battery"
asked() { curl -s -o body -w "%{http_code}" -b $1 -c $1 -H "Origin: http://localhost" -H "X-Erf: 1" -H "X-Erf-Proof: $(cat proof)" -H "Content-Type: application/json" "${@:3}" localhost/api/$2; }
post() { local json=${3:-}; asked $1 $2 -d "${json:-"{}"}"; }
expect() { local got; got=$("${@:3}"); [ "$got" = "$1" ] || fail "$2: $got instead of $1: $(cat body)"; }
sure() { post admin password/confirm "{\"password\":\"$good\"}" > /dev/null; jq -r .proof body > proof; }
now() { asked admin remote > /dev/null; jq -r "$1" body; }
# becomes <jq> <value> [seconds]
becomes() { local i; for i in $(seq ${3:-40}); do [ "$(now "$1")" != "$2" ] || return 0; sleep 1; done; fail "$1 is not $2: $(cat body)"; }
link() { becomes '.link != null' true; now .link; }
register() { hs auth register --user $1 --auth-id "${2##*/}" > register 2>&1 || fail "headscale: $(cat register)"; }
is_off() { [ "$(systemctl show -P ActiveState erf-remote erf-remote-watch | sort -u | xargs)" = inactive ] && ! ip link show erf-remote 2>/dev/null && [ ! -e /var/lib/erf/remote ] && [ ! -e /var/lib/erf/remote.json ]; }

# The internet, with a public address. All of it is gone after a restart.
outside() {
  ip netns add erf-out
  ip link add erfout address 02:00:00:00:00:21 type veth peer name eth0 netns erf-out
  ip addr add 198.51.100.2/24 dev erfout; ip link set erfout up
  ip -n erf-out addr add 198.51.100.1/24 dev eth0; ip -n erf-out link set eth0 up; ip -n erf-out link set lo up
  local run="systemd-run -q --collect -p NetworkNamespacePath=/run/netns/erf-out -E SSL_CERT_FILE=$dir/cert.pem"
  $run --unit=check-headscale $dir/tools/bin/headscale -c $dir/headscale.yaml serve
  mkdir -p $dir/computer
  $run --unit=check-computer $dir/tools/bin/tailscaled --tun=userspace-networking --port=0 --statedir=$dir/computer --socket=$dir/computer/socket --no-logs-no-support
  # Something that answers, on that computer and in this home.
  $run --unit=check-computer-web -E PATH=$PATH $dir/tools/bin/socat TCP-LISTEN:8080,fork,reuseaddr 'SYSTEM:echo hello; sleep 2'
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
systemctl stop "check-*" 2>/dev/null || true; ip netns del erf-out 2>/dev/null || true; ip netns del erf-home 2>/dev/null || true
# Of a run that did not get to the end.
systemctl stop erf-remote; rm -rf /var/lib/erf/remote /var/lib/erf/remote.json
rm -rf computer db.sqlite* *.key admin member cas; echo > proof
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
echo "{ \"acls\": [ { \"action\": \"accept\", \"src\": [\"*\"], \"dst\": [\"*:*\"] } ] }" > policy.json
outside
hs users create anna > /dev/null; hs users create bob > /dev/null
computer up --login-server=https://198.51.100.1 --auth-key=$(hs preauthkeys create -u 1 -o json | jq -r .key) --hostname=computer --timeout=60s
'

# The box's side of that: where the account is, the computer's key, and an app that may reach everything at home.
root '
mkdir -p /var/lib/erf-help
cat > /etc/nixos/check-19.nix <<N
{
  erf.remote.server = "https://198.51.100.1";
  systemd.services.erf-remote.environment.SSL_CERT_FILE = "$dir/cert.pem";
  erf.admin.authorizedKeys = [ "$(cat id.pub)" ];
}
N
cd /etc/nixos; grep -q check-19 host.nix || sed -i "s|^    ./test-registry.nix|&\n    ./check-19.nix|" host.nix
mkdir -p apps/checkout; busybox=$(unset SSL_CERT_FILE; image busybox)
printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "name = \"checkout\"" "uid = 50021" "ports.web.port = 9981" > apps/checkout/app.toml
printf "name: checkout\nservices: { web: { image: \"%s\", stop_grace_period: 1s, command: [httpd, -f, -p, \"9981\", -h, /etc], ports: [\"9981:9981\"] } }\n" "$busybox" > apps/checkout/compose.yml
jq "del(.apps.checkout) | .apps.freshrss = { enabled: false, egress: { lan: { mode: \"all\", devices: [] } } }" state.json > state.new; mv state.new state.json
git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "check 19" --allow-empty
env -u SSL_CERT_FILE nixos-rebuild switch --flake /etc/nixos#box > $dir/switch 2>&1 || fail "the switch: $(tail -n 5 $dir/switch)"
cd $dir
systemctl restart systemd-tmpfiles-resetup; [ ! -e /var/lib/erf-help ] || fail "the key of Ask for help is still there"
is_off || fail "something runs before anyone asked"
erf people remove --all --yes > /dev/null
code=$(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}")
expect 200 "an Admin" post admin codes/use "{\"code\":\"$code\",\"password\":\"$good\",\"name\":\"Ann\",\"device\":\"check\"}"; jq -r .proof body > proof
expect 200 "adding a Member" post admin people/add "{\"name\":\"Ben\"}"
expect 200 "the Member" post member codes/use "{\"code\":\"$(jq -r .code body)\",\"password\":\"$good\",\"device\":\"check\"}"
'

root '
look() { ip -br link | grep -v erf-remote; ip route; cat /etc/resolv.conf; }
[ "$(now .state)" = off ] || fail "not off: $(cat body)"
for what in connect off; do expect 403 "a Member, $what" post member remote/$what; done
expect 403 "a Member, how it is" asked member remote
echo > proof; expect 403 "with only the cookie" post admin remote/connect
[ "$(jq -r .code body)" = password-needed ] && is_off || fail "does not ask for the password"
look > look-before
link=$(erf remote on tailscale --json | jq -r .link)
[ "$(erf remote on tailscale --json | jq -r .link)" = "$link" ] && erf remote | grep -qF "$link" || fail "another link each time"
[[ $link = https://198.51.100.1/* ]] || fail "the link: $link"
! runuser -u nobody -- cat /run/erf/remote.json 2>/dev/null || fail "everyone on the box can read the link"
erf remote off > /dev/null < /dev/null; is_off || fail "cancelling leaves something"
sure; post admin remote/connect > /dev/null & sleep 0.3; expect 200 "cancelling at once" post admin remote/off; wait; is_off || fail "cancelling at once leaves something"
sure; expect 200 "connecting again" post admin remote/connect
link=$(link)
register anna "$link"
becomes .state on; becomes .isConnected true
erf remote | grep -q "^On, in the Tailscale of anna" || fail "erf remote: $(erf remote)"
[ "$(now .address)" = "$(hostname).check.example" ] && [[ $(now .account) = anna* ]] || fail "says: $(cat body)"
look | diff look-before - || fail "it takes a route or DNS from outside"
grep -h remote-on /var/lib/erf/history/*.jsonl | jq -se "last | .by.name == \"Ann\" and (.account | startswith(\"anna\"))" > /dev/null || fail "not in the history"
'
ok "an Admin connects it with the password and a link; cancelling leaves nothing"

root '
systemd-run -q --collect --unit=check-app -E PATH=$PATH $dir/tools/bin/socat TCP6-LISTEN:8097,ipv6only=0,fork,reuseaddr "SYSTEM:echo hello; sleep 2"
iptables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept; ip6tables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept
ip netns exec erf-home curl -s -m 9 --retry 5 --retry-delay 1 --retry-connrefused --http0.9 http://10.66.0.1:8097 | grep -q hello || fail "control: that port is not open at home"
for ip in $(box_ip 0) $(box_ip 1); do
  reach $ip 22 || fail "no SSH at $ip"
  for port in 8097 8099 5999 53 5353; do ! reach $ip $port || fail "port $port is open at $ip"; done
  printf "GET /api/session HTTP/1.0\r\nHost: $(hostname).check.example\r\n\r\n" | (cat; sleep 3) | limit=8 computer nc $ip 80 | grep -q signed-out || fail "no dashboard at $ip"
done
printf "GET / HTTP/1.0\r\nHost: evil.example\r\n\r\n" | (cat; sleep 3) | limit=8 computer nc $(box_ip 0) 80 | grep -q "403" || fail "the dashboard answers to any name"
[ "$(outside_ssh admin@$(box_ip 0) sudo id -un)" = root ] || fail "no SSH from outside"
for tables in iptables ip6tables; do
  $tables -I erf-lan -i erf-remote -p tcp --dport 8097 -j RETURN
  reach $(box_ip $([ $tables = iptables ] && echo 0 || echo 1)) 8097 || fail "control: $tables: refused by something else than the rules"
  $tables -D erf-lan -i erf-remote -p tcp --dport 8097 -j RETURN
done
systemctl reload firewall; reach $(box_ip 0) 22 && ! reach $(box_ip 0) 8097 || fail "other rules after the firewall loads again"
'
ok "the dashboard and SSH, and no other port, over IPv4 and IPv6"

root '
uid=$(jq -r .apps.freshrss.uid /etc/erf/apps.json) to=$(computer ip -4) to6=$(computer ip -6)
as() { setpriv --reuid=$1 --clear-groups timeout 5 bash -c "exec 3<>/dev/tcp/$2/8080; head -c 5 <&3" 2>/dev/null | grep -q hello; }
as 0 $to && as 0 $to6 || fail "control: root does not reach the computer outside"
as $uid 10.66.0.2 || fail "control: the app does not reach the home network"
! as $uid $to && ! as $uid $to6 || fail "an app reaches the devices outside"
! runuser -u nobody -- $dir/tools/bin/tailscale --socket=/run/erf-remote/socket status > /dev/null 2>&1 || fail "everyone on the box can use it"
ask() { printf -- "$1\n" | runuser -u ${2:-erf} -- $dir/tools/bin/socat -t 30 - UNIX-CONNECT:/run/erf-remote-ask.sock 2>/dev/null; }
[ -z "$(ask "off null" nobody)" ] || fail "anyone may turn it off"
for what in "" "up" "offf" "\noff" "off; touch $dir/ran" "\$(touch $dir/ran)"; do [ -z "$(ask "$what null")" ] || fail "takes: $what"; done
curl -s --unix-socket /run/erf-remote/socket -X POST http://local-tailscaled.sock/localapi/v0/debug-optional-features | jq -e ".Features | has(\"portmapper\") and ([has(\"ssh\", \"taildrop\", \"c2n\", \"wakeonlan\", \"remoteconfig\")] | any | not)" > /dev/null || fail "tailscaled does more than it needs to"
[ ! -e ran ] && [ "$(now .state)" = on ] || fail "one of those did something"
'
ok "apps do not reach the devices outside, and only the dashboard may ask root"

root '
web() { (printf "GET /hostname HTTP/1.0\r\n\r\n"; sleep 3) | limit=8 computer nc $1 9981 2>/dev/null | grep "200 OK" > /dev/null; }
# Not `grep -q`: it stops at the first line, and nc then fails on the next.
# Over IPv4: Docker has the ports of apps on nothing else, also at home.
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 1; done; }
change() {
  expect 202 "opening it to $1" post admin apps/checkout/network "{\"ingress\":{\"from\":\"$1\"}}"; settled
  asked admin apps > /dev/null; jq -e ".apps.checkout | .exposure == \"$1\" and .failure == null" body > /dev/null || fail "$1: $(jq -c .apps.checkout body)"
}
expect 202 "installing it" post admin apps/checkout/install; settled
curl -sf -o /dev/null http://localhost:9981/hostname || fail "the app does not answer"
! web $(box_ip 0) && ! web $(box_ip 1) || fail "an app for at home is open outside"
expect 403 "a Member" post member apps/checkout/network "{\"ingress\":{\"from\":\"private\"}}"
expect 409 "to everyone" post admin apps/checkout/network "{\"ingress\":{\"from\":\"public\"}}"
change private; for _ in $(seq 5); do ! web $(box_ip 0) || break; done; web $(box_ip 0) || fail "not open outside"
! reach $(box_ip 0) 8097 || fail "another port opened with it"
mkfifo hold; limit=90 computer nc $(box_ip 0) 9981 < hold > /dev/null 2>&1 & open=$!
exec 9> hold; printf "GET " >&9; sleep 2; kill -0 $open || fail "control: nothing stays open"
change lan; ! web $(box_ip 0) && ! web $(box_ip 1) || fail "still open outside"
(printf x >&9) 2>/dev/null || true; sleep 3; ! kill -0 $open 2>/dev/null || fail "what was open outside stays open"
exec 9>&-; rm hold
curl -sf -o /dev/null http://localhost:9981/hostname || fail "closed at home too"
'
ok "an app opens outside when an Admin chooses that, and closes again"

# As if address.ts had made it: 103-https.sh checks that.
root '
domain=lab.brabo.test ip=10.66.0.1 pem=/var/lib/erf/tls/box.pem
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout own.key -out own.pem -days 30 -subj /CN=$domain -addext "subjectAltName=DNS:$domain,DNS:*.$domain" 2>/dev/null
cat own.pem own.key > $pem; chgrp caddy $pem; chmod 640 $pem
echo "{\"state\":\"on\",\"domain\":\"$domain\",\"zone\":\"brabo.test\",\"ip\":\"$ip\",\"until\":null}" > /var/lib/erf/address-now.json
switched() {
  (cd /etc/nixos; jq "$1" state.json > state.new; mv state.new state.json; git -c user.name=erf -c user.email=erf@localhost commit -qam "check 19"
  env -u SSL_CERT_FILE nixos-rebuild switch --flake /etc/nixos#box) > $dir/switch 2>&1 || fail "the switch: $(tail -n 5 $dir/switch)"
}
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 1; done; }
change() { expect 202 "opening it to $1" post admin apps/checkout/network "{\"ingress\":{\"from\":\"$1\"}}"; settled; }
printf "#!/bin/sh\nexec ip netns exec erf-out $dir/tools/bin/tailscale --socket=$dir/computer/socket nc $ip 443\n" > way; chmod +x way
systemd-run -q --collect --unit=check-way -E PATH=$PATH $dir/tools/bin/socat TCP-LISTEN:4443,bind=127.0.0.1,fork,reuseaddr EXEC:$dir/way
# secure <name> <path>: from the computer outside. Prints the status code; the answer is in got.
secure() { curl -s -m 20 --cacert own.pem -o got -w "%{http_code}" --resolve "$1:4443:127.0.0.1" "https://$1:4443$2" || true; }
switched ".address = \"$domain\""
becomes .own.address $domain; becomes .own.isLed false
computer set --accept-routes; ! reach $ip 22 || fail "a way there before anyone allowed it"
hs nodes approve-routes -i $(hs nodes list -o json | jq -r "map(select(.given_name | startswith(\"$(hostname)\"))) | last | .id") -r $ip/32 > /dev/null
becomes .own.isLed true
for _ in $(seq 10); do [ "$(secure $domain /)" != 200 ] || break; sleep 1; done
[ "$(secure $domain /)" = 200 ] || fail "no dashboard there"
[ "$(secure checkout.$domain /hostname)" = 403 ] && grep -q "checkout is only open at home" got || fail "an app for at home: $(cat got)"
[ "$(curl -s --cacert own.pem -o /dev/null -w "%{http_code}" --resolve "checkout.$domain:443:$ip" https://checkout.$domain/hostname)" = 200 ] || fail "closed at home"
change private; [ "$(secure checkout.$domain /hostname)" = 200 ] || fail "not open outside: $(cat got)"
change lan; [ "$(secure checkout.$domain /hostname)" = 403 ] || fail "still open outside"
for port in 8097 8099 9981 65443; do ! reach $ip $port || fail "port $port is open at the address"; done
ip netns exec erf-home curl -s -m 5 -k -o /dev/null https://10.66.0.1:65444 && fail "the door for outside is open at home"
echo "{\"state\":\"off\"}" > /var/lib/erf/address-now.json; switched "del(.address)"
becomes .own null; ! reach $ip 22 || fail "the way there is still open"
[ "$(iptables -t nat -S erf-outside | wc -l)" = 1 ] || fail "the rule is still there"
systemctl stop check-way; rm $pem
'
ok "the address with HTTPS works outside, once an Admin allows the way there, with only the apps that are open there"

root '
hs nodes expire -i $(hs nodes list -o json | jq -r "map(select(.given_name | startswith(\"$(hostname)\"))) | last | .id") > /dev/null
becomes .state waiting; asked admin apps > /dev/null; jq -e ".notices | any(.kind == \"remote-ends\")" body > /dev/null || fail "no notice that it ended"
link=$(link)
register anna "$link"
becomes .state on
sure; expect 200 "signing in again" post admin remote/connect
link=$(link); [ "$(now .state)" = on ] && reach $(box_ip 0) 22 || fail "signing in again cuts it off at once"
# By another Admin, into another account.
expect 200 "another Admin" post admin people/add "{\"name\":\"Cas\",\"role\":\"admin\"}"
expect 200 "Cas" post cas codes/use "{\"code\":\"$(jq -r .code body)\",\"password\":\"$good\",\"device\":\"check\"}"; jq -r .proof body > proof
expect 200 "Cas signing in" post cas remote/connect
register bob "$(link)"; becomes ".account | startswith(\"bob\")" true
grep -h remote-on /var/lib/erf/history/*.jsonl | jq -se "last | .by.name == \"Cas\" and (.account | startswith(\"bob\"))" > /dev/null || fail "the history names someone else"
sync
'
cut_power
root '
outside; for _ in $(seq 60); do ! computer status > /dev/null 2>&1 || break; sleep 1; done
becomes .state on; becomes .isConnected true 90; reach $(box_ip 0) 22 || fail "not back after a power cut"
ip link set erfout down; becomes .isConnected false 200; [ "$(now .state)" = on ] || fail "forgets the account without internet"
ip link set erfout up; becomes .isConnected true 120
ip=$(box_ip 0)
expect 200 "turning it off" post admin remote/off
is_off && ! reach $ip 22 || fail "still something on"
[ "$(now .state)" = off ] && grep -q remote-off /var/lib/erf/history/*.jsonl || fail "says: $(cat body)"
'
ok "signing in again, a power cut, no internet, and off"
echo PASS

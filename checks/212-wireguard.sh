#!/usr/bin/env bash
# Who gets in: devices at home, by their private address, and nobody else. And those that Ann lets in with WireGuard: her phone
# gets the dashboard and SSH from outside and nothing else, a computer without a key nothing at all, and who is removed is out
# at once. Phones are network namespaces with an address outside. Needs a box that checks/01 has been on, and restarts it.
# Not covered: real phones and routers, opening an app (checks/19 does, by the same rules), finding the home's address.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#{wireguard-tools,pkgsStatic.busybox} | sed "s|$|/bin|" | paste -sd:)
dir=/root/check-212; mkdir -p $dir; cd $dir; box=10.213.77.1
# phone <name> <n>: somewhere on the internet, with a way to the box. Gone after a restart.
phone() {
  ip netns add $1; ip link add out$2 type veth peer name eth0 netns $1
  ip addr add 198.51.$2.2/24 dev out$2; ip link set out$2 up
  ip -n $1 addr add 198.51.$2.1/24 dev eth0; ip -n $1 link set eth0 up; ip -n $1 link set lo up
  ip -n $1 route add default via 198.51.$2.2
}
# connect <name>: with the file that it got.
connect() {
  ip -n $1 link delete wg0 2>/dev/null || true
  ip -n $1 link add wg0 type wireguard
  grep -vE "^(Address|DNS)" $1.conf | ip netns exec $1 wg setconf wg0 /dev/stdin
  ip -n $1 addr add $(sed -n "s/^Address = //p" $1.conf) dev wg0; ip -n $1 link set wg0 up
  ip -n $1 route add $box dev wg0
}
on() { ip netns exec "$@"; }
# opens <name> <address> <port>
opens() { on $1 busybox nc -w 3 $2 $3 </dev/null >/dev/null 2>&1; }
# finds <name> [type]: its address, for the phone.
finds() { { on phone busybox nslookup -type=${2:-a} $1 $box || true; } | sed "1,/^Name/d; s/^Address: *//"; }
# closed <name> <address> <port...>: at the same time, as no answer at all takes the 3 seconds.
closed() {
  local port tries=()
  for port in "${@:3}"; do is_closed $1 $2 $port & tries+=($!); done
  for port in "${!tries[@]}"; do wait ${tries[$port]} || fail "$1 gets to $2, ${*:port+3:1}"; done
}
is_closed() { ! opens "$@"; }
adds() {
  confirms; does remote/devices/add "{\"person\":\"$2\",\"name\":\"$1\"}"; jq -r .config /tmp/body > $1.conf
  jq -e ".code | length > 40 and all(.[]; length == 88 or length > 80)" /tmp/body > /dev/null || fail "no QR code"
}
id_of() { [ "$(ann remote)" = 200 ]; jq -r ".devices[] | select(.name == \"$1\") | .id" /tmp/body; }
person() { [ "$(ann people)" = 200 ]; jq -r ".[] | select(.name == \"$1\") | .id" /tmp/body; }
'
box() { on_box bash -c "PS4='+T \$EPOCHREALTIME '; set -x; $lib$(cat)"; }

box <<'EOF'
# Of a run that did not get to the end.
for one in phone tablet home; do ip netns del $one 2>/dev/null || true; done
for one in out1 out2 homelan; do ip link del $one 2>/dev/null || true; done
systemctl stop check-app check-names 2>/dev/null || true; curl -sf -o /dev/null --unix-socket /run/erf-dashboard/admin.sock -X POST http://localhost/api/remote/off || true
sysctl -qw net.ipv4.ip_forward=0; systemctl reload firewall
claims
sees remote '.state == "off"' || fail "it is on already"
[ "$(ann remote/wireguard {})" = 403 ] || fail "turns on without the password"
wrong() { local code=0; erf "$@" > said 2>&1 < /dev/null || code=$?; [ $code = 2 ] || fail "erf $*: $code, $(cat said)"; }
erf remote on wireguard > said || fail "erf remote on wireguard"; grep -q "UDP port 51820" said || fail "it doesn't say what to do in the router: $(cat said)"
sees remote '.state == "wireguard" and .port == 51820 and .devices == [] and .lan != null' || fail "says: $(cat /tmp/body)"
confirms; [ "$(ann remote/connect {})" = 500 ] || fail "Tailscale starts beside it"
! erf remote on tailscale > said 2>&1 && grep -q "erf remote off" said || fail "erf remote on tailscale: $(cat said)"
[ "$(ann remote/address '{"host":"1.2.3.4\nPostUp = id"}')" = 400 ] || fail "takes any address"
erf remote change --home-address 198.51.1.2 | grep -q 198.51.1.2 || fail "erf remote change"
confirms; does people/add '{"name":"Ben"}'; confirms; does people/add '{"name":"Cas"}'
adds phone $(person Ann)
wrong remote add tablet; erf remote add tablet --person ben --file > tablet.conf 2> said || fail "erf remote add: $(cat said)"
erf remote add tv --person Ann 2> said | grep -q "▀" || fail "no QR code: $(cat said)"
# On a terminal it has colours, and a camera needs each line whole.
erf remote remove TV > /dev/null; script -qec "erf remote add tv --person Ann" /dev/null < /dev/null > drawn || fail "erf remote add, on a terminal: $(cat -v drawn)"
[ "$(grep -c $'\e\\[97;40m.*\e\\[0m' drawn)" -gt 20 ] && ! grep -q $'^\\[97;40m' drawn || fail "the QR code on a terminal: $(cat -v drawn | head -n 6)"
erf remote remove TV > /dev/null; erf remote > said; ! grep -q "  tv " said || fail "it is still there"
adds third $(person Cas)
[ "$(ann remote/devices/add '{"person":"nobody","name":"x"}')" = 404 ] || fail "a device of nobody"
key=$(sed -n 's/^PrivateKey = //p' phone.conf)
[ ${#key} = 44 ] || fail "no key"
! grep -rqF "$key" /var/lib/erf /run/erf /run/erf-dashboard /tmp/systemd-private-* 2>/dev/null || fail "the box keeps the key of a phone"
[ -z "$(journalctl -b --no-pager | grep -F "$key" || true)" ] || fail "the key of a phone is in the log"
[ "$(stat -c '%a %U' /var/lib/erf/wireguard /var/lib/erf/wireguard/key | xargs)" = "700 root 600 root" ] || fail "others can read the box's key"
did "turns on WireGuard, and adds devices whose keys the box does not keep"
EOF

box <<'EOF'
phone phone 1; phone tablet 2; connect phone; connect tablet
# Something that answers on the box, open at home as the port of an app is; and in her home.
systemd-run -q --collect --unit=check-app $(command -v busybox) nc -lk -p 8097 -e echo hello
for tables in iptables ip6tables; do $tables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept; done
ip netns add home; ip link add homelan type veth peer name eth0 netns home; ip link set homelan up
ip -n home link set eth0 up; ip -n home link set lo up
for net in 10.66.0.%/24 100.64.0.%/24 fd66::%/64 2001:db8::%/64; do
  nodad=$([[ $net != *::* ]] || echo nodad)
  ip addr add ${net/\%/1} dev homelan $nodad; ip -n home addr add ${net/\%/2} dev eth0 $nodad
done
ip -n home route add default via 10.66.0.1
until_true eval '! ip -6 -br addr show dev homelan tentative | grep -q fe80'
until_true eval '! ip -n home -6 -br addr show dev eth0 tentative | grep -q fe80'
reach() { on home timeout 3 bash -c "</dev/tcp/$1/$2" 2>/dev/null; }
for address in 10.66.0.1 fd66::1 "$(ip -6 -br addr show dev homelan scope link | grep -om1 'fe80[^/ ]*' | head -n 1)%eth0"; do
  for port in 22 80 8097; do reach $address $port || fail "a device at home does not get to $address, $port"; done
done
refused() {
  local start=$SECONDS
  for address in 100.64.0.1 2001:db8::1; do
    for port in 22 80 8097; do ! reach $address $port || fail "a public address gets to $address, $port$1"; done
  done
  [ $((SECONDS - start)) -lt 3 ] || fail "public addresses wait for a timeout instead of being refused"
}
refused; systemctl reload firewall; refused " after the firewall loads again"
# It is this rule that refuses them, not the network of this check.
for tables in iptables ip6tables; do $tables -D INPUT -j erf-lan; done
for tables in iptables ip6tables; do $tables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept; done
for address in 100.64.0.1 2001:db8::1; do for port in 22 80 8097; do reach $address $port || fail "control: $address, $port is closed without the rule too"; done; done
systemctl reload firewall; refused " after the firewall brings the rule back"
iptables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept
did "gets in from any private address at home, and nobody does from a public one"

on home busybox httpd -p 80 -h /etc; on tablet busybox httpd -p 80 -h /etc
opens home 10.66.0.1 8097 || fail "control: that port is not open at home"
curl -s -m 5 -o /dev/null http://10.66.0.2 || fail "control: nothing answers at home"

name=$(hostname).internal
finds $name | grep -q $box || fail "no DNS"
! on phone busybox nslookup $name $box 2>&1 | grep NXDOMAIN || fail "asking for IPv6 says that there is no such name"
# Instead of a router: a name outside, and one that routers have for themselves. Not with an address at home or from an example,
# as those are never passed on.
cp /etc/resolv.conf resolv.conf
systemd-run -q --collect --unit=check-names $(nix build --no-link --print-out-paths nixpkgs#dnsmasq)/bin/dnsmasq --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts \
  --listen-address=127.0.0.3 --bind-interfaces --host-record=outside.test,45.67.89.10,2606:4700::7 --host-record=fritz.box,45.67.89.11
echo "nameserver 127.0.0.3" > /etc/resolv.conf
until_true eval '[ -n "$(finds outside.test)" ]'
busybox nslookup -type=aaaa outside.test | grep -q "^Address: 2606:4700::7" || fail "control: the box finds no IPv6 address"
[ -z "$(finds outside.test aaaa)" ] || fail "the phone is told IPv6 addresses"
busybox nslookup -type=a fritz.box | grep -q "^Address: 45.67.89.11" || fail "control: the box does not find fritz.box"
[ -z "$(finds fritz.box)" ] || fail "the phone is told names at home"
cp resolv.conf /etc/resolv.conf; systemctl stop check-names
[ "$(on phone curl -s -m 5 --resolve $name:80:$box http://$name/api/session | jq -r .state)" = signed-out ] || fail "no dashboard at $name"
opens phone $box 22 || fail "no SSH"
closed phone $box 8097 5999 5353 631
# Phones that try more than their file says.
ip -n phone route add 10.66.0.0/24 dev wg0
for one in phone tablet; do
  ip -n $one route add 10.213.77.0/24 dev wg0
  on $one wg set wg0 peer $(sed -n 's/^PublicKey = //p' $one.conf) allowed-ips 0.0.0.0/0
done
tablet=$(sed -n 's/^Address = \(.*\)\/32/\1/p' tablet.conf)
opens tablet $box 22 || fail "control: the tablet is not in"
forward=$(sysctl -n net.ipv4.ip_forward); sysctl -qw net.ipv4.ip_forward=1
closed phone 10.66.0.2 80; closed phone $tablet 80; closed phone 10.66.0.1 8097
iptables -D FORWARD -i erf-remote -j DROP; opens phone $tablet 80 || fail "control: refused by something else than the rule"
iptables -I FORWARD -i erf-remote -j DROP; sysctl -qw net.ipv4.ip_forward=$forward
until_true sees remote '[.devices[] | .seen != null] == [true, true, false]'
did "gets the dashboard and SSH on her phone, by name, and no other port, device or home network"

# As if address.ts had made it: 103-https.sh checks that.
own=lab.brabo.test pem=/var/lib/erf/tls/box.pem
$(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout own.key -out own.pem -days 30 -subj /CN=$own -addext "subjectAltName=DNS:$own" 2>/dev/null
cat own.pem own.key > $pem; chgrp caddy $pem; chmod 640 $pem
jq ".address = \"$own\"" /etc/nixos/state.json > state.json; cp state.json /etc/nixos/state.json; switch
finds $own | grep -q $box || fail "no DNS for the address with HTTPS"
[ "$(on phone curl -s -m 5 --cacert own.pem --resolve $own:443:$box -o /dev/null -w "%{http_code}" https://$own/)" = 200 ] || fail "no dashboard with HTTPS"
iptables -I nixos-fw -p tcp --dport 8097 -j nixos-fw-accept
did "gets the address with HTTPS on her phone"

# With a key that the box doesn't know, and with the tablet's address.
cp phone.conf stranger.conf; sed -i "s|^PrivateKey = .*|PrivateKey = $(wg genkey)|" stranger.conf
mv phone.conf own.conf; cp stranger.conf phone.conf; connect phone; closed phone $box 80 22
cp own.conf phone.conf; sed -i "s|^Address = .*|Address = $tablet/32|" phone.conf; connect phone; closed phone $box 80
cp own.conf phone.conf; connect phone; opens phone $box 80 || fail "control: her own key does not work any more"
closed phone 198.51.1.2 80 22
did "keeps out who has no key, or another's address"

erf remote | grep -q "  phone  (Ann. Last connected" || fail "erf remote: $(erf remote)"
does remote/devices/$(id_of phone)/remove {}
closed phone $box 80 22; opens tablet $box 80 || fail "the tablet is out as well"
does people/$(person Ben)/remove {}; closed tablet $box 80
sees remote '[.devices[].name] == ["third"]' || fail "Ben's device is still there"
mv third.conf phone.conf; connect phone; opens phone $box 80 || fail "control: the third is not in"
[ -e /run/systemd/timesync/synchronized ] || fail "the clock of this box is not set"
confirms; does people/$(person Cas)/change "{\"expiresAt\":$(($(date +%s) + 5))}"; opens phone $box 80 || fail "out before his last day is over"
until_true is_closed phone $box 80; until_true sees remote '.devices == []'
adds phone $(person Ann); connect phone; opens phone $box 80 || fail "can't be added again"
did "removes a device, a person, and has one whose last day passes: out at once"

adds tablet $(person Ann); connect tablet; opens tablet $box 80 || fail "control: the tablet is not in"
tablet=$(id_of tablet); slow=/run/systemd/system/erf-wireguard.service.d; mkdir -p slow $slow
printf '#!/bin/sh\nsleep 3\nexec %s "$@"\n' $(command -v wg) > slow/wg; chmod +x slow/wg
printf '[Service]\nEnvironment="PATH=%s"\n' "$dir/slow:$(systemctl show -P Environment erf-wireguard | grep -oP '(^| )PATH=\K[^ ]+')" > $slow/slow.conf
systemctl daemon-reload; systemctl stop erf-wireguard; systemctl start --no-block erf-wireguard
until_true ip link show erf-remote > /dev/null 2>&1
[ "$(systemctl show -P ActiveState erf-wireguard)" = activating ] || fail "control: it does not start slowly"
does remote/devices/$tablet/remove {}
until_true systemctl -q is-active erf-wireguard; until_true opens phone $box 80
closed tablet $box 80 22
rm -r $slow; systemctl daemon-reload
did "removes a device while WireGuard starts: out too"
EOF

key=${ERF_KEY:-$HOME/.ssh/erf_admin}
as() { ssh -F none ${target_ssh[@]+"${target_ssh[@]}"} -o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$@"; }
[ "$(as -i "$key" "admin@$target_host" sudo id -un)" = root ] || { echo "FAIL: the admin cannot log in and become root"; exit 1; }
! out=$(as -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=0 "admin@$target_host" true 2>&1) && grep -qF '(publickey)' <<<"$out" || { echo "FAIL: sshd takes more than keys: $out"; exit 1; }
! as -i "$key" "root@$target_host" true 2>/dev/null || { echo "FAIL: root can log in"; exit 1; }
echo "ok: SSH, by key, as admin only"

reboot_box
box <<'EOF'
until_true sees remote '.state == "wireguard" and (.devices | length) == 1'
phone phone 1; connect phone; until_true opens phone $box 80; closed phone $box 8097
finds $(hostname).internal | grep -q $box || fail "no DNS after a restart"
code=0; erf remote off < /dev/null > /tmp/said 2>&1 || code=$?; [ $code = 2 ] && grep -q -- --yes /tmp/said || fail "erf remote off does not ask: $(cat /tmp/said)"
opens phone $box 80 || fail "it is off before anyone said yes"
[ "$(erf remote off --yes --json)" = '{"state":"off"}' ] || fail "erf remote off"
closed phone $box 80; ! ip link show erf-remote 2>/dev/null || fail "still there"
[ ! -e /var/lib/erf/wireguard ] && [ ! -e /var/lib/erf/wireguard.json ] || fail "leaves its key"
[ "$(systemctl show -P ActiveState erf-wireguard erf-wireguard-names | sort -u | xargs)" = inactive ] || fail "something still runs"
sees remote '.state == "off"' || fail "says: $(cat /tmp/body)"
did "still gets in after a restart, and turns it off"
EOF
echo PASS

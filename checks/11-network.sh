#!/usr/bin/env bash
# Who can reach the test box, and by which name: the admin over SSH from the Mac, and devices in network namespaces
# cabled to the box with addresses inside and outside the private ranges. By hand with ~/.ssh/erf_admin.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1

box() { on_box bash -c "$(cat)"; }
as() { ssh -F none ${target_ssh[@]+"${target_ssh[@]}"} -o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$@"; }
fail() { echo "FAIL: $1"; exit 1; }

key=${ERF_KEY:-$HOME/.ssh/erf_admin}
[ "$(as -i "$key" "admin@$target_host" sudo id -un)" = root ] || fail "the admin cannot log in and become root"
out=$(as -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=0 "admin@$target_host" true 2>&1) && fail "logged in without a key"
grep -qF '(publickey)' <<<"$out" || fail "sshd offers more than keys: $out"
as -i "$key" "root@$target_host" true 2>/dev/null && fail "root can log in"
grep -qix 'permitrootlogin no' <<<"$(box <<<'sshd -T')" || fail "sshd allows root"
echo "ok: ssh, by key, as admin only"

box <<'EOF'
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
name=$(hostname)

before=$(sha256sum /etc/ssh/ssh_host_ed25519_key)
systemctl restart sshd-keygen sshd
[ "$(sha256sum /etc/ssh/ssh_host_ed25519_key)" = "$before" ] || fail "sshd replaced its host key"
[ "$(sshd -T | grep -ci '^hostkey ')" = 1 ] || fail "sshd uses host keys besides the pinned one"
echo "ok: host key is kept"

own=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)
resolved=$(getent ahostsv4 $name.local | awk 'NR == 1 { print $1 }')
[ -n "$resolved" ] && ip -br addr | grep -qF " $resolved/" || fail "the box does not resolve $name.local to itself: $resolved"
# With a conflict avahi would call itself <name>-2.
[ "$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName)" = "s \"$name\"" ] || fail "avahi took another name"
# What is on the first screen, as text.
screen() { fold -w "$(stty -F /dev/tty1 size | cut -d' ' -f2)" /dev/vcs1; }
shows() { for _ in $(seq 10); do ! grep -qF "$1" <<<"$(screen)" || return 0; sleep 1; done; fail "the screen does not show $1: $(screen)"; }
shows "http://$name.local"; shows "http://$own"
[ "$(grep -c "http://$name.local" <<<"$(screen)")" = 1 ] || fail "the screen repeats itself: $(screen)"
! grep -qE "podman|10\.88\.|login:" <<<"$(screen)" || fail "the screen shows what nobody needs: $(screen)"
echo "ok: $name.local, console"
# As at boot, when a DNS update meets it while it starts; and after dying without cleaning up.
back() { for _ in $(seq 10); do sleep 1; [ "$(getent ahostsv4 $name.local | awk 'NR == 1 { print $1 }')" = "" ] || return 0; done; fail "$name.local does not come back after $1"; }
for _ in 1 2 3; do
  systemctl stop avahi-daemon 2>/dev/null; systemctl start --no-block avahi-daemon
  until read -r pid < /run/avahi-daemon/pid; do :; done 2>/dev/null
  kill -HUP $pid; sleep 0.5; back "a DNS update"
done
kill -KILL $(cat /run/avahi-daemon/pid); back "avahi died"
echo "ok: avahi comes back"
# With a loose cable it is written again and again, and apps have to hear of the last time too.
cp -p /etc/resolv.conf /tmp/check-11-resolv
for _ in $(seq 8); do cat /tmp/check-11-resolv > /etc/resolv.conf; sleep 0.8; done
systemctl is-active -q erf-egress-dns.path || fail "the box no longer looks at its DNS servers: $(systemctl show erf-egress-dns.path -p Result --value)"
echo "ok: DNS servers that change many times in a row"

# An app on a network of its own, and one on the box's.
for app in jackett skoop; do
  status=/var/lib/erf/apply/check-11-$app.json; rm -f $status
  echo '{ "app": "'$app'", "enabled": true, "running": true }' > /run/erf/requests/check-11-$app.json
  until grep -qE '"state": "(applied|failed|reverted|rejected)"' $status 2>/dev/null; do sleep 1; done
  grep -q '"state": "applied"' $status || fail "$app: $(cat $status)"
done

cleanup() {
  ip netns del erf-peer 2>/dev/null || true
  ip netns del erf-cable 2>/dev/null || true
  ip netns pids erf-router 2>/dev/null | xargs -r kill || true
  ip netns del erf-router 2>/dev/null || true
  ip link del erfrouter 2>/dev/null || true
  ip link del erfpeer 2>/dev/null || true
  ip link del erfcable 2>/dev/null || true
  systemctl reload firewall
}
trap cleanup EXIT
cleanup

ip netns add erf-peer
ip link add erfpeer type veth peer name eth0 netns erf-peer
ip link set erfpeer up; ip -n erf-peer link set eth0 up
for net in 10.66.0.%/24 100.64.0.%/24 fd66::%/64 2001:db8::%/64; do
  nodad=$([[ $net != *::* ]] || echo nodad)
  ip addr add ${net/\%/1} dev erfpeer $nodad; ip -n erf-peer addr add ${net/\%/2} dev eth0 $nodad
done
reach() { ip netns exec erf-peer timeout 3 bash -c "</dev/tcp/$1/$2" 2>/dev/null; }

# Until the link-local addresses are ready.
for _ in $(seq 20); do ! ip -6 -br addr show dev erfpeer tentative | grep -q fe80 || sleep 0.5; done; sleep 1
for port in 22 80 5700 9117; do reach 10.66.0.1 $port || fail "a private IPv4 address cannot reach :$port"; done
for port in 22 80; do reach fd66::1 $port || fail "a private IPv6 address cannot reach :$port"; done
reach "$(ip -6 -br addr show dev erfpeer scope link | grep -om1 'fe80[^/ ]*' | head -n 1)%eth0" 80 || fail "a link-local IPv6 address cannot reach :80"
# Skoop announces itself with every address it finds; clients would try that for the box's name.
tcpdump=$(nix build --no-link --print-out-paths nixpkgs#tcpdump.out)/bin/tcpdump
uplink=$(ip route show default | awk '{ print $5; exit }')
systemctl stop erf-app-skoop.target
timeout 60 $tcpdump -i $uplink -nn -v -l udp port 5353 > /tmp/check-11-mdns 2>/dev/null &
systemctl start --no-block erf-app-skoop.target
for _ in $(seq 50); do ! grep -q "_skoop._tcp.local.*:5700" /tmp/check-11-mdns || break; sleep 1; done
kill %1
grep -q "_skoop._tcp.local.*:5700" /tmp/check-11-mdns || fail "skoop does not announce itself"
! grep -q " $name\.local\. .*A 10\." /tmp/check-11-mdns || fail "an app announces the box's name with the wrong address"
echo "ok: private addresses reach ssh, the dashboard and apps"
for address in 10.66.0.1 [fd66::1]; do
  code=0; ip netns exec erf-peer curl -sgk -m 3 -o /dev/null https://$address/ || code=$?
  [ $code = 7 ] || fail "https on $address is not refused at once: curl ends with $code"
done
echo "ok: without an address of its own, the box refuses https at once"
kill -KILL $(systemctl show -P MainPID caddy); start=$(date +%s%N)
until curl -sf -m 5 -o /dev/null localhost/api/session; do [ $(($(date +%s%N) - start)) -lt 5000000000 ] || fail "no dashboard after the proxy died"; sleep 0.1; done
echo "ok: the proxy comes back, after $((($(date +%s%N) - start) / 1000000)) ms; it takes $(($(systemctl show -P MemoryCurrent caddy) / 1048576)) MB"

start=$(date +%s)
for address in 100.64.0.1 2001:db8::1; do
  for port in 22 80 5700 9117; do ! reach $address $port || fail "a public address reaches :$port on $address"; done
done
[ $(($(date +%s) - start)) -lt 3 ] || fail "public addresses wait for a timeout instead of being refused"
systemctl reload firewall
! reach 100.64.0.1 9117 || fail "a public address reaches a published port after a firewall reload"
# Control: it is this rule that refuses them, not the test's network.
iptables -D INPUT -j erf-lan
for port in 22 80 5700 9117; do reach 100.64.0.1 $port || fail "control: :$port is unreachable without the rule too"; done
systemctl reload firewall
! reach 100.64.0.1 22 || fail "reloading the firewall does not bring the rule back"
echo "ok: other addresses are refused"

# A laptop cabled straight to the box: nobody hands out addresses. One cable only: two would both be 169.254.0.0/16.
ip link del erfpeer
ip netns add erf-cable
# A fixed MAC address, like a real card's: udev would replace a random one while dhcpcd is using it.
ip link add erfcable address 02:00:00:00:00:11 type veth peer name eth0 netns erf-cable
ip link set erfcable up; ip -n erf-cable link set eth0 up
ip -n erf-cable addr add 169.254.7.7/16 dev eth0
ip -n erf-cable route add 224.0.0.0/4 dev eth0
# Not dig: it ignores answers that do not come from the address it asked. The address is the end of the answer.
cat > /tmp/check-11.js <<JS
const socket = require("dgram").createSocket("udp4");
const query = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...["$name", "local"].flatMap((l) => [l.length, ...Buffer.from(l)]), 0, 0, 1, 0, 1];
socket.on("message", (m) => { console.log(m.subarray(-4).join(".")); process.exit(); });
socket.bind(() => socket.send(Buffer.from(query), 5353, "224.0.0.251"));
setTimeout(() => process.exit(1), 1000);
JS
bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
for _ in $(seq 30); do
  found=$(ip netns exec erf-cable $bun /tmp/check-11.js || true)
  [ -z "$found" ] || break; sleep 1
done
[[ $found == 169.254.* ]] || fail "$name.local does not resolve over a direct cable: $(ip -br addr show dev erfcable; journalctl -u dhcpcd -n 15 --no-pager -o cat)"
ip netns exec erf-cable curl -sf -m 5 -o /dev/null --resolve $name.local:80:$found http://$name.local/ || fail "the dashboard does not answer on $found"
# The other end has nothing else, like a box whose router gives it no address. Away from home counts for nothing here.
ip -n erf-cable link add erf-remote type dummy; ip -n erf-cable addr add 10.213.77.1/24 dev erf-remote; ip -n erf-cable link set erf-remote up
page=$(sleep 6 | ip netns exec erf-cable timeout -k 1 5 script -qc "$(systemctl cat erf-screen | sed -n 's/^ExecStart=//p')" /dev/null || true)
[[ $page == *"gives $name no address"*"http://$name.local"* && $page != *169.254.* && $page != *10.213.* ]] || fail "without an address from a router, the screen shows: $page"
! grep -qF "169.254." <<<"$(screen)" || fail "the screen shows an address that the box gave itself: $(screen)"
echo "ok: direct cable, $name.local is $found"
ip link del erfcable

# A router whose DNS knows devices by the name they give for their address, as dnsmasq (OpenWrt, Pi-hole) does. It offers
# no way out, or the box would start using it.
ip netns add erf-router
ip link add erfrouter address 02:00:00:00:00:12 type veth peer name eth0 netns erf-router
ip -n erf-router addr add 10.77.0.1/24 dev eth0; ip -n erf-router addr add fd77::1/64 dev eth0 nodad
ip -n erf-router link set lo up; ip link set erfrouter up; ip -n erf-router link set eth0 up
dnsmasq=$(nix build --no-link --print-out-paths nixpkgs#dnsmasq)/bin/dnsmasq
# Without what an earlier run was given: confirming that does not tell a new router the name.
rm -f /tmp/check-11-leases /var/lib/dhcpcd/erfrouter.lease*
ip netns exec erf-router $dnsmasq --keep-in-foreground --conf-file=/dev/null --user=root --no-resolv --no-hosts --domain=internal \
  --dhcp-range=10.77.0.10,10.77.0.50,1h --dhcp-range=fd77::10,fd77::50,64,1h --dhcp-option=3 --dhcp-option=6 --dhcp-option=option6:dns-server \
  --enable-ra --ra-param=eth0,0,0 --dhcp-leasefile=/tmp/check-11-leases --log-facility=- 2>/tmp/check-11-dnsmasq &
dig=$(nix build --no-link --print-out-paths nixpkgs#dnsutils)/bin/dig
ask() { ip netns exec erf-router $dig +short +time=1 +tries=1 @10.77.0.1 $name.internal $1 2>/dev/null || true; }
for _ in $(seq 40); do v4=$(ask A) v6=$(ask AAAA); [ -z "$v4" ] || [ -z "$v6" ] || break; sleep 1; done
[[ $v4 == 10.77.0.* ]] || fail "the router does not learn the box's name over DHCP: $(tail -n 5 /tmp/check-11-dnsmasq)"
[[ $v6 == fd77:* ]] || fail "the router does not learn the box's name over DHCPv6: $(cat /tmp/check-11-leases)"
for address in $v4 [$v6]; do
  # The router knows the address before the box uses it: it first makes sure that nobody else has it.
  ip netns exec erf-router curl -sf --connect-timeout 2 --retry 10 --retry-delay 1 --retry-all-errors -o /dev/null --resolve "$name.internal:80:$address" http://$name.internal/api/session || fail "the dashboard does not answer as $name.internal on $address"
done
echo "ok: a router's DNS has $name.internal as $v4 and $v6"
EOF

[ "$(box <<<'nix eval --json "/var/lib/erf-src?dir=dev#nixosConfigurations.example.config.services.openssh.authorizedKeysFiles"')" = '["/etc/ssh/authorized_keys.d/%u","/var/lib/erf/ssh/%u"]' ] || fail "sshd takes keys from elsewhere"
box >/dev/null <<<'nix eval --raw "/var/lib/erf-src?dir=dev#nixosConfigurations.example.config.system.build.toplevel.drvPath"' || fail "the x86 example does not evaluate"
echo PASS
